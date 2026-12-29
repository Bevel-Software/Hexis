import http, { type Server as HttpServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import AdmZip from 'adm-zip';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalFilesystem } from '@mastra/core/workspace';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { ToolRegistry } from '../../tool-registry/index.js';
import { createToolHandlerFactory, VersionControlHooks } from '../../../__tests__/tool-wiring.js';
import type { ToolContext } from '../../tool-helpers/index.js';
import type { ToolAuth } from '../../tool-auth/index.js';
import type { IAccessControl } from '../../access/index.js';
import { AccessDeniedError, toKbRelative, type IChangeReadGate } from '../../access-model/index.js';
import { AccessFileNotEditedError, isAccessFile, normalizeWorkspacePath, PathHeldError } from '../../kb-fs/index.js';
import { PushNeedsAgentResolutionError } from '../../../shared/domain-errors.js';
import { READ_ONLY_CODE, type IWriteAccess } from '../../write-access/index.js';
import { registerWorkspaceTools } from '../workspace.tools.js';
import { RoutineWritePolicyService } from '../routine-write-policy.js';
import { ToolDescriptionNotes } from '../agent-access.gate.js';
import { DocExtractService } from '../file-readers/doc-extract.service.js';
import { WorkerDocumentExtractor } from '../file-readers/extract-in-worker.js';
import {
  AgentUploadStore,
  assertUploadsRootOutsideWorkspaces,
  UPLOAD_TOKEN_REFUSAL,
} from '../agent-upload.store.js';
import { createAgentUploadRoutes, isAgentUploadRawBodyPath } from '../agent-upload.routes.js';
import { MAX_UPLOAD_BYTES, ZIP_UPLOAD_MAX_BYTES } from '../upload-limits.js';
import { FileStorage, namedNow, namingStored, storedFileText, type StoredFile } from '../../file-storage/index.js';
import { MemoryObjectStore } from '../../../__tests__/memory-object-store.js';
import type { WorkspaceService } from '../workspace.service.js';
import { DEFAULT_KB_LAYOUT } from '@bevel-software/platform-shared';
import { sharedFileRules } from '../../agent-instructions/index.js';
import { JobRunner, MemorySharedState } from '../../../state-memory/index.js';
import { InProcessKeyedLock as MemoryKeyedLock } from '../../../shared/in-process-keyed-lock.js';
import { AlwaysHeldLease } from '../../../__tests__/always-held-lease.js';
import { interruptingSharedState } from '../../../__tests__/interrupting-shared-state.js';
import { agentTransferErasure } from '../agent-transfer-erasure.js';

/**
 * The upload route an agent lands files by, end to end: a token, bytes sent to
 * the address with no session of any kind, and an apply that commits them on a
 * branch.
 *
 * Every Scenario in `Agent uploads files: Specification` has a test here. The
 * filesystem is a REAL `LocalFilesystem` over a temp dir, with a `writeFiles`
 * stand-in for the locking batch (as `workspace.tools.test.ts` uses): the
 * tests assert what the TOOL controls — one batch for the whole upload, a
 * per-path outcome, and the exact bytes on disk. That the batch is atomic is
 * asserted where it lives, in `locking-filesystem.test.ts`.
 */

const KB_DIR = 'knowledge-base';
/** A draft branch — not one `testKbContext` protects. */
const DRAFT = 'draft';
/** A branch the test context protects, where the lock gate's write rules apply. */
const PROTECTED = '~primary~target-company-state';
const PUBLIC_BASE = 'https://kb.example.com';
const ACCESS_FILE_SENTENCE =
  'access.md is written by Hexis from the access settings and is not edited; change access in the Share dialog.';
/** Every id names an account: for the suites that are not about an account going away. */
const everyAccount = async (): Promise<boolean> => true;

const allowAll = {
  canRead: async () => true,
  canReadBatch: async (_w: string, _u: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  canWrite: async () => true,
  canDownload: async () => true,
  canOwner: async () => true,
  canWriteBatch: async (_w: string, _u: string, rels: string[]) => new Map(rels.map((rel) => [rel, true])),
  eligibleWriters: async () => ({ roles: ['Admin'], users: [] }),
} as unknown as IAccessControl;

/**
 * Access control that, on a protected branch, denies `write` for an
 * explicit set of repo-relative paths — the verdict the destination's
 * preflight (`writeBlocked`) and each path's lock (the write rule
 * `acquireLock` asks) consult. Everything else is allowed, so a test says
 * exactly which path it is about.
 */
function denyWritesAtHead(denied: (rel: string) => boolean): IAccessControl {
  return {
    ...allowAll,
    canRead: async () => true,
    canWrite: async (_w: string, _u: string, rel: string) => !denied(rel),
    canWriteBatch: async (_w: string, _u: string, rels: string[]) => new Map(rels.map((rel) => [rel, !denied(rel)])),
    eligibleWriters: async () => ({ roles: ['Editor'], users: [{ name: 'Ada', email: 'ada@x' }] }),
  } as unknown as IAccessControl;
}

/** Every server a test started — a second one stands for a second caller. */
let servers: HttpServer[] = [];
let tempDir = '';
let uploadsDir = '';
let docCacheDir = '';
let fs: LocalFilesystem;
let uploads: AgentUploadStore;
/** The runner of the store's sweep job, when a test asked for sweeps on a timer. */
let sweeper: JobRunner | undefined;
let toolRegistry: ToolRegistry;
/** One entry per `writeFiles` batch the tools landed: the paths it carried. */
let batches: string[][] = [];
/** One entry per folder turn a tool took: the folder it named. */
let folderTurns: string[] = [];
/** How many folder turns are held right now — a batch reads it to prove it ran inside one. */
let turnsHeld = 0;
/** The depth `turnsHeld` stood at while each `writeFiles` batch landed. */
let batchTurnDepth: number[] = [];
/**
 * Held by a test that wants an apply to WAIT, standing in for the folder turn
 * a concurrent `delete_folder` would be holding over the same subtree.
 */
let folderTurnGate: Promise<void> | undefined;
/**
 * Resolved the moment a tool ASKS for a folder turn — before any wait on
 * `folderTurnGate`. A test awaits this instead of sleeping: when it resolves,
 * the apply is parked on the gate with certainty, not with probability.
 */
let folderTurnAsked: Promise<void>;
let announceFolderTurnAsked: () => void;
/** When set, someone of this name holds a lock the next batch needs: it is refused whole, nothing written. */
let lockHeldBy: string | undefined;
/** When set, the next batch's commit lands and its push needs resolution. */
let pushNeedsResolution = false;
/** For each file a batch landed, whether its content was the address of a file kept for that very write. */
let landedNamed: boolean[] = [];

interface StartOptions {
  access?: IAccessControl;
  /** The read-before-write gate the tools are handed (none by default, as in most harnesses). */
  changeGate?: IChangeReadGate;
  userId?: string;
  userEmail?: string;
  ttlMs?: number;
  maxBytes?: number;
  /** How many tokens one user may hold open at once. */
  maxOpenPerUser?: number;
  /** Start the periodic sweep at this interval BEFORE any token is issued. */
  sweepEveryMs?: number;
  /** The store's listing seam, for a test that needs to hold a sweep open. */
  listRoot?: (root: string) => Promise<string[]>;
  /** `WorkspaceService.incomingFileAt`. Default: no path's files are kept in a file storage, as in most harnesses. */
  incomingFileAt?: WorkspaceService['incomingFileAt'];
  /**
   * Mount against a store that is already running, so a second server can
   * stand for a second caller — a different connection key, the same server's
   * store — without the first one's state being thrown away.
   */
  store?: AgentUploadStore;
  /**
   * The deployment’s write verdict, as a host fills it. Default (absent) is
   * core’s own: always writable.
   */
  writeAccess?: IWriteAccess;
}

async function start(options: StartOptions = {}): Promise<string> {
  const { access = allowAll, userId = 'u', userEmail = 'e@x' } = options;
  if (options.store === undefined) {
    tempDir = await mkdtemp(join(tmpdir(), 'ws-upload-'));
    uploadsDir = await mkdtemp(join(tmpdir(), 'agent-uploads-'));
    docCacheDir = await mkdtemp(join(tmpdir(), 'ws-upload-doc-'));
    batches = [];
    folderTurns = [];
    batchTurnDepth = [];
    turnsHeld = 0;
    folderTurnGate = undefined;
    folderTurnAsked = new Promise<void>((resolve) => (announceFolderTurnAsked = resolve));
    lockHeldBy = undefined;
    pushNeedsResolution = false;
    landedNamed = [];
  }
  fs = new LocalFilesystem({ basePath: tempDir, contained: true });
  // The harness speaks the paths the TOOLS speak: a fixture written here as
  // `Skills/x.md` lands where a tool asking for `Skills/x.md` will read it.
  for (const method of ['readFile', 'writeFile', 'appendFile', 'deleteFile', 'mkdir', 'stat'] as const) {
    const inner = (fs as unknown as Record<string, (...a: unknown[]) => unknown>)[method].bind(fs);
    (fs as unknown as Record<string, unknown>)[method] = (path: string, ...rest: unknown[]) =>
      inner(normalizeWorkspacePath(path, KB_DIR), ...rest);
  }
  const plainWriteFile = fs.writeFile.bind(fs);
  const kb = testKbContext({ kbDirName: KB_DIR });
  /**
   * Stands in for `LockingFilesystem.writeFiles` on `branch`. Each path's lock
   * meets the gates `acquireLock` asks — on a protected branch the write rule
   * at HEAD, refused with the eligible writers; on every branch
   * read-before-write, as the access double's read verdict (no case here
   * creates a folder directly under a root, the one exception the real gate
   * makes) — and a refused lock is the caller's `refused` to drop (or to
   * refuse the batch with, before anything lands). Then it honours the caller's under-lock `check` (run with the
   * paths "locked", just before any byte lands) and writes only what the
   * check keeps. Content arrives as a Buffer from an apply, and is written
   * through untouched — which is the property byte-for-byte landing rests on.
   * As the real batch does, a lock another holds (`lockHeldBy`) refuses it
   * with `PathHeldError` before anything is written, and a commit whose push
   * needs resolution (`pushNeedsResolution`) throws that error once the files
   * are written.
   */
  const batchOn = (branch: string) => async (
    writes: { path: string; content: string | Buffer }[],
    _summary: string,
    deletes: string[] = [],
    check?: (
      pending: readonly { path: string; content: string | Buffer }[],
    ) => Promise<{ path: string; content: string | Buffer }[]>,
    refused?: (path: string, err: unknown) => void,
  ) => {
    const ws = encodeURIComponent(branch);
    /** The refusal the gates give `wsPath`'s lock, or null when they give it. */
    const lockRefusal = async (wsPath: string): Promise<AccessDeniedError | AccessFileNotEditedError | null> => {
      if (isAccessFile(wsPath)) return new AccessFileNotEditedError(wsPath);
      const rel = toKbRelative(wsPath, KB_DIR);
      if (rel === null) return null;
      if (kb.isProtectedBranch(branch) && !(await access.canWrite(ws, userEmail, rel))) {
        const eligible = await access.eligibleWriters(ws, rel);
        return new AccessDeniedError({ path: wsPath, eligibleRoles: eligible.roles, eligibleUsers: eligible.users });
      }
      if (await access.canRead(ws, userEmail, rel)) return null;
      return new AccessDeniedError({ path: wsPath, eligibleRoles: [], eligibleUsers: [], unreadable: rel });
    };
    if (lockHeldBy !== undefined) throw new PathHeldError([...writes.map((w) => w.path), ...deletes].sort()[0], lockHeldBy);
    let locked = writes;
    for (const w of [...writes].sort((x, y) => (x.path < y.path ? -1 : 1))) {
      const refusal = await lockRefusal(w.path);
      if (refusal === null) continue;
      if (!refused) throw refusal;
      refused(w.path, refusal);
      locked = locked.filter((l) => l.path !== w.path);
    }
    const landing = check ? await check(locked) : locked;
    batches.push(landing.map((w) => w.path));
    landedNamed.push(...landing.map((w) => namedNow(w.content) !== null));
    batchTurnDepth.push(turnsHeld);
    for (const w of landing) await plainWriteFile(w.path, w.content as never);
    for (const p of deletes) await fs.deleteFile(p);
    if (pushNeedsResolution && landing.length > 0) {
      throw new PushNeedsAgentResolutionError(branch, landing[0].path, 'rejected', 'retry later', 'refused');
    }
  };
  /** The filesystem a tool on `branch` writes through: this one, with the batch for that branch. */
  const filesystemOn = (branch: string): LocalFilesystem =>
    Object.assign(Object.create(fs) as LocalFilesystem, { writeFiles: batchOn(branch) });

  uploads =
    options.store ??
    new AgentUploadStore({
      accountExists: everyAccount,
      shared: new MemorySharedState(),
      locks: new MemoryKeyedLock(),
      root: uploadsDir,
      publicBaseUrl: PUBLIC_BASE,
      tokenPrefix: 'bevel-up_',
      ...(options.ttlMs !== undefined ? { ttlMs: options.ttlMs } : {}),
      ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
      ...(options.maxOpenPerUser !== undefined ? { maxOpenPerUser: options.maxOpenPerUser } : {}),
      ...(options.listRoot !== undefined ? { listRoot: options.listRoot } : {}),
    });
  // The store's own sweep job, run as a server-worker runs it, at the pace the test asks for.
  if (options.sweepEveryMs !== undefined) {
    sweeper = new JobRunner(new AlwaysHeldLease());
    sweeper.register({ ...uploads.jobs()[0]!, everyMs: options.sweepEveryMs });
    sweeper.start();
  }

  const registry = new ToolRegistry();
  toolRegistry = registry;
  const resolve = async (auth: ToolAuth, signal: AbortSignal, sessionId?: string): Promise<ToolContext> => ({
    user: { id: userId, email: userEmail, name: 'N' },
    scope: auth.scope,
    source: auth.source,
    sessionId,
    abortSignal: signal,
    workspaceService: {
      getOrCreateForBranch: async (branch: string) => ({
        id: encodeURIComponent(branch),
        name: branch,
        absolutePath: tempDir,
        createdAt: '',
        kbDirName: KB_DIR,
      }),
      getWorkspacePath: async () => tempDir,
      incomingFileAt: options.incomingFileAt ?? (async () => null),
      readPlaceOf: async () => ({ repoDir: `${tempDir}/knowledge-base`, gitDir: `${tempDir}/knowledge-base`, store: null }),
      hasBootstrappedWorkspace: async () => false,
      // Stands in for `WorkspaceService.withFolderTurn`: records the folder
      // whose turn was taken, and waits on `folderTurnGate` on the way in so a
      // test can hold the subtree the way a concurrent `delete_folder` holds
      // it. The real one serialises overlapping subtrees; what a tool test can
      // check is that the tool TAKES the turn, over the right folder, and that
      // it lands nothing until the turn is its own.
      withFolderTurn: async <T>(_id: string, dir: string, op: () => Promise<T>): Promise<T> => {
        folderTurns.push(dir);
        announceFolderTurnAsked();
        if (folderTurnGate !== undefined) await folderTurnGate;
        turnsHeld++;
        try {
          return await op();
        } finally {
          turnsHeld--;
        }
      },
    } as never,
    versionControlService: {} as never,
    events: {} as never,
    getFilesystem: async (branch: string) => filesystemOn(branch),
  });
  const toolHandler =
    options.writeAccess !== undefined
      ? createToolHandlerFactory(resolve, options.writeAccess)
      : createToolHandlerFactory(resolve);
  const fakeAuth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.toolAuth = { source: 'external', userId, scope: 'write' };
    next();
  };
  const app = express();
  app.use((req, res, next) => (isAgentUploadRawBodyPath(req.path) ? next() : express.json()(req, res, next)));
  const router = express.Router();
  registerWorkspaceTools(
    registry,
    router,
    fakeAuth,
    toolHandler,
    new DocExtractService(docCacheDir, new WorkerDocumentExtractor()),
    access,
    testKbContext({ kbDirName: KB_DIR }),
    { recoveryBotEmail: 'recovery-bot@bevel.local', hooks: new VersionControlHooks(), notes: new ToolDescriptionNotes() },
    new RoutineWritePolicyService(),
    {} as never,
    undefined,
    options.changeGate,
    uploads,
  );
  router.use(createAgentUploadRoutes({ uploads }));
  app.use('/api', router);
  const httpServer = await new Promise<HttpServer>((r) => {
    const s = app.listen(0, () => r(s));
  });
  servers.push(httpServer);
  return `http://127.0.0.1:${(httpServer.address() as { port: number }).port}`;
}

afterEach(async () => {
  await sweeper?.stop();
  sweeper = undefined;
  for (const server of servers) await new Promise<void>((r) => server.close(() => r()));
  servers = [];
  for (const dir of [tempDir, uploadsDir, docCacheDir]) {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
  tempDir = '';
  uploadsDir = '';
  docCacheDir = '';
});

const call = (base: string, tool: string, body: unknown = {}) =>
  fetch(`${base}/api/agent/tools/${tool}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
    body: JSON.stringify(body),
  });

const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;

interface Issued {
  uploadUrl: string;
  token: string;
  expiresAt: string;
  expiresInSeconds: number;
  maxBytes: number;
}

const request = async (base: string): Promise<Issued> =>
  json<Issued>(await call(base, 'request_file_upload', {}));

/** POST bytes to the token's address, exactly as `curl --data-binary` would. */
const send = (
  base: string,
  token: string,
  filename: string,
  data: Buffer,
  contentType = 'application/octet-stream',
) =>
  fetch(`${base}/api/agent/uploads/${encodeURIComponent(token)}?filename=${encodeURIComponent(filename)}`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: new Uint8Array(data),
  });

interface ApplyAnswer {
  destination: string;
  count: number;
  total: number;
  files: { path: string; outcome: string; error?: string; message?: string }[];
  truncated?: boolean;
  error?: string;
  proposal?: { targetBranch: string; draftBranch: string; steps: { tool: string }[] };
  canPropose?: boolean;
}

const apply = async (base: string, body: Record<string, unknown>): Promise<ApplyAnswer> =>
  json<ApplyAnswer>(await call(base, 'apply_file_upload', body));

const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

function zipOf(entries: Record<string, Buffer | string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(entries)) {
    zip.addFile(name, Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'));
  }
  return zip.toBuffer();
}

/**
 * A zip whose members keep the names given here VERBATIM. `AdmZip.addFile`
 * sanitizes what it is handed — `../outside.md` goes in as `outside.md` — so a
 * test about an entry name that climbs out has to set the name afterwards, as
 * the tools that write such archives do.
 */
function zipWithRawNames(entries: Record<string, Buffer | string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(entries)) {
    const placeholder = `__raw_${zip.getEntries().length}`;
    zip.addFile(placeholder, Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'));
    const added = zip.getEntries().find((e) => e.entryName === placeholder);
    if (!added) throw new Error(`could not add "${name}" to the test archive`);
    added.entryName = name;
  }
  return zip.toBuffer();
}

/**
 * A one-entry zip whose headers CLAIM `declaredSize` uncompressed bytes while
 * holding only `content`.
 *
 * What a zip bomb looks like to a reader before it decompresses anything, and
 * the only way to write one in a test without allocating the bytes it claims:
 * the uncompressed-size field is patched in both the local file header and the
 * central directory, which is where every reader takes an entry's size from.
 * An apply that believed the field only after inflating would have to hold the
 * expansion in memory to find out.
 */
function zipWithDeclaredSize(name: string, content: string, declaredSize: number): Buffer {
  const buffer = zipOf({ [name]: content });
  // The uncompressed-size field: 22 bytes into a local file header, 24 into a
  // central-directory one (see APPNOTE 4.3.7 and 4.3.12).
  for (const [signature, offset] of [
    [0x04034b50, 22],
    [0x02014b50, 24],
  ] as const) {
    for (let at = 0; at + 4 <= buffer.length; at++) {
      if (buffer.readUInt32LE(at) === signature) buffer.writeUInt32LE(declaredSize, at + offset);
    }
  }
  return buffer;
}

/** A real PNG: the 1×1 transparent one, so the bytes are a genuine image. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const outcomeAt = (answer: ApplyAnswer, path: string) => answer.files.find((f) => f.path === path);

describe('request_file_upload', () => {
  it('answers a one-time address, a token, the expiry and the size limit', async () => {
    const base = await start();
    const issued = await request(base);
    expect(issued.uploadUrl).toBe(`${PUBLIC_BASE}/api/agent/uploads/${encodeURIComponent(issued.token)}`);
    expect(issued.token.startsWith('bevel-up_')).toBe(true);
    // 32 random bytes, base64url — nothing derived from the user or the clock.
    expect(issued.token.length).toBeGreaterThan(40);
    expect(Date.parse(issued.expiresAt)).toBeGreaterThan(Date.now());
    expect(issued.expiresInSeconds).toBeGreaterThan(0);
    expect(issued.maxBytes).toBe(MAX_UPLOAD_BYTES);
  });

  it('mints a different token every time', async () => {
    const base = await start();
    const [a, b] = [await request(base), await request(base)];
    expect(a.token).not.toBe(b.token);
  });

  /**
   * A token is permission to put the deployment's whole upload limit on its
   * disk for a TTL. Unbounded, one caller asks for a hundred and sends against
   * all of them at once.
   */
  it('refuses another token once one user holds the most they may, and gives one back when it is applied', async () => {
    const base = await start({ maxOpenPerUser: 2 });
    const first = await request(base);
    await request(base);
    const refused = await call(base, 'request_file_upload', {});
    expect(refused.status).toBe(429);
    expect((await json<{ error: string }>(refused)).error).toContain('already hold 2 upload tokens');

    // Applying one spends it, and its place is free again.
    await send(base, first.token, 'a.md', Buffer.from('a'));
    const landed = await apply(base, { branch: DRAFT, token: first.token, destination: `${KB_DIR}/Drop` });
    expect(outcomeAt(landed, `${KB_DIR}/Drop/a.md`)).toMatchObject({ outcome: 'created' });
    expect((await call(base, 'request_file_upload', {})).status).toBe(200);
  });

  /**
   * A token whose expiry has passed is not held any more — unless its upload
   * is still arriving. That one keeps a connection and a file open exactly as
   * a live token does, and letting it fall out of the count at expiry let a
   * caller keep a full set of slow uploads going and ask for another.
   */
  it('counts an upload still arriving as held, past its token\'s expiry', async () => {
    const ttlMs = 1_000;
    const base = await start({ ttlMs, maxOpenPerUser: 1 });
    const { token } = await request(base);
    const issuedAt = Date.now();
    let finish!: () => void;
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        controller.close();
      },
    });
    const arriving = fetch(`${base}/api/agent/uploads/${encodeURIComponent(token)}?filename=slow.bin`, {
      method: 'POST',
      body,
      // Node's fetch requires this for a streamed request body.
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    // The upload has REACHED the store — its first bytes are staged — while the
    // token was still good. Waited for, not assumed from a delay: a request
    // that arrived only after the expiry would be refused at the door, pinned
    // by nothing, and this would be measuring something else.
    const staged = Date.now() + 5_000;
    while ((await readdir(uploadsDir).catch(() => [])).length === 0) {
      expect(Date.now(), 'the upload never reached the store').toBeLessThan(staged);
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(Date.now() - issuedAt, 'the upload arrived after its token had expired').toBeLessThan(ttlMs);
    // Now past the expiry, with the body still open.
    await new Promise((r) => setTimeout(r, Math.max(0, issuedAt + ttlMs + 150 - Date.now())));
    expect((await call(base, 'request_file_upload', {})).status).toBe(429);

    // Once it has ended it is received, and may be applied for a third of the token's life
    // from then: the token is held that long, and the place is free once it has passed.
    finish();
    expect((await arriving).status).toBe(200);
    expect((await call(base, 'request_file_upload', {})).status).toBe(429);
    await new Promise((r) => setTimeout(r, ttlMs / 3 + 150));
    expect((await call(base, 'request_file_upload', {})).status).toBe(200);
  });

  it('is on both tool surfaces, with apply_file_upload', async () => {
    await start();
    const names = (await toolRegistry.listExternal()).map((t) => t.name);
    expect(names).toContain('request_file_upload');
    expect(names).toContain('apply_file_upload');
    const internal = (await toolRegistry.listInternal()).map((t) => t.name);
    expect(internal).toContain('request_file_upload');
    expect(internal).toContain('apply_file_upload');
  });
});

describe('the upload route', () => {
  it('stores the bytes outside every workspace and names what it received', async () => {
    const base = await start();
    const { token } = await request(base);
    const res = await send(base, token, 'notes.md', Buffer.from('hello'));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ filename: 'notes.md', bytes: 5, kind: 'file' });
    // BESIDE the workspaces root, never inside one: the bytes are content the
    // server has accepted and not yet judged.
    expect(uploadsDir.startsWith(tempDir)).toBe(false);
    const stored = await readdir(uploadsDir);
    expect(stored).toHaveLength(1);
    expect(await readFile(join(uploadsDir, stored[0]), 'utf8')).toBe('hello');
  });

  it('counts a zip\'s entries in the answer', async () => {
    const base = await start();
    const { token } = await request(base);
    const zip = zipOf({ 'SKILL.md': '# Skill\n', 'docs/a.md': 'a', 'logo.png': PNG });
    const res = await send(base, token, 'skill.zip', zip);
    expect(await json(res)).toEqual({ filename: 'skill.zip', bytes: zip.byteLength, kind: 'zip', entries: 3 });
  });

  it('needs no session of any kind — the token is the whole credential', async () => {
    const base = await start();
    const { token } = await request(base);
    // No Authorization header at all, which is what an agent's `curl` sends.
    const res = await fetch(`${base}/api/agent/uploads/${token}?filename=x.md`, {
      method: 'POST',
      body: Buffer.from('x'),
    });
    expect(res.status).toBe(200);
  });

  it('keeps the exact bytes even when the sender claims a JSON content-type', async () => {
    const base = await start();
    const { token } = await request(base);
    // `curl --data-binary @f -H 'content-type: application/json'` — the global
    // JSON parser must not have drained the stream (isAgentUploadRawBodyPath).
    const body = Buffer.from('{"not":"json at all\\u0000"}\u0000\u0001', 'utf8');
    const res = await send(base, token, 'raw.bin', body, 'application/json');
    expect(await json(res)).toMatchObject({ bytes: body.byteLength });
  });

  it('refuses an upload over the limit, naming the limit', async () => {
    const base = await start({ maxBytes: 1024 });
    const { token, maxBytes } = await request(base);
    expect(maxBytes).toBe(1024);
    const res = await send(base, token, 'big.bin', Buffer.alloc(2048, 7));
    expect(res.status).toBe(413);
    expect((await json<{ error: string }>(res)).error).toContain('1024 byte upload limit');
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('discards a token on request, with the bytes sent against it, the token in a header', async () => {
    const base = await start();
    const discard = (token: string) =>
      fetch(`${base}/api/agent/uploads`, { method: 'DELETE', headers: { 'x-upload-token': token } });
    const { token } = await request(base);
    expect((await send(base, token, 'a.md', Buffer.from('a'))).status).toBe(200);
    expect(await readdir(uploadsDir)).toHaveLength(1);
    expect((await discard(token)).status).toBe(204);
    expect(await readdir(uploadsDir)).toEqual([]);
    // Spent: neither an apply nor a second discard can use it.
    const applied = await call(base, 'apply_file_upload', { branch: DRAFT, token, destination: KB_DIR });
    expect(applied.ok).toBe(false);
    expect(batches).toEqual([]);
    const again = await discard(token);
    expect(again.status).toBe(404);
    expect((await json<{ error: string }>(again)).error).toBe(UPLOAD_TOKEN_REFUSAL);
    // A token nothing was sent against goes the same way, and its slot with it.
    const { token: unsent } = await request(base);
    expect((await discard(unsent)).status).toBe(204);
    expect((await send(base, unsent, 'b.md', Buffer.from('b'))).status).toBe(404);
  });

  it('refuses to discard a token an apply is holding, and leaves its bytes', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'a.md', Buffer.from('a'));
    await uploads.claim(token, 'u');
    const res = await fetch(`${base}/api/agent/uploads`, { method: 'DELETE', headers: { 'x-upload-token': token } });
    expect(res.status).toBe(404);
    expect(await readdir(uploadsDir)).toHaveLength(1);
    await uploads.release(token);
  });

  it('refuses to discard a token whose bytes are still arriving, and the upload finishes whole', async () => {
    const base = await start();
    const { token } = await request(base);
    const head = Buffer.from('the first half, ');
    const tail = Buffer.from('and the second half');
    let finish!: () => void;
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new Uint8Array(head));
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        controller.enqueue(new Uint8Array(tail));
        controller.close();
      },
    });
    const arriving = fetch(`${base}/api/agent/uploads?filename=held.md`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-upload-token': token },
      body,
      // Node's fetch requires this for a streamed request body.
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    // Waited for, not assumed from a delay: the body has reached the store
    // and its first bytes are staged, with the request still open.
    const staged = Date.now() + 5_000;
    while ((await readdir(uploadsDir).catch(() => [])).length === 0) {
      expect(Date.now(), 'the upload never reached the store').toBeLessThan(staged);
      await new Promise((r) => setTimeout(r, 10));
    }

    const res = await fetch(`${base}/api/agent/uploads`, { method: 'DELETE', headers: { 'x-upload-token': token } });
    expect(res.status).toBe(404);
    expect((await json<{ error: string }>(res)).error).toBe(UPLOAD_TOKEN_REFUSAL);
    // The file being written is still there, and the token still good.
    expect(await readdir(uploadsDir)).toHaveLength(1);

    finish();
    expect((await arriving).status).toBe(200);
    const whole = Buffer.concat([head, tail]);
    expect((await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Held` })).count).toBe(1);
    expect(sha(await readFile(join(tempDir, KB_DIR, 'Held/held.md')))).toBe(sha(whole));
  });

  it('refuses a second upload against the same token', async () => {
    const base = await start();
    const { token } = await request(base);
    expect((await send(base, token, 'a.md', Buffer.from('a'))).status).toBe(200);
    const second = await send(base, token, 'b.md', Buffer.from('b'));
    expect(second.status).toBe(404);
    expect((await json<{ error: string }>(second)).error).toBe(UPLOAD_TOKEN_REFUSAL);
  });

  it('refuses an unknown token with one message that says nothing about it', async () => {
    const base = await start();
    const res = await send(base, 'bevel-up_nope', 'a.md', Buffer.from('a'));
    expect(res.status).toBe(404);
    expect((await json<{ error: string }>(res)).error).toBe(UPLOAD_TOKEN_REFUSAL);
  });

  it('tells an unknown token nothing about its OTHER mistakes either', async () => {
    const base = await start();
    // No file name at all, and a name no filesystem would keep — both
    // ordinarily a 400 that says which. Against a token that does not exist
    // they get the one refusal instead: "that is not a usable file name" is an
    // answer only somebody entitled to send a file should be able to collect.
    for (const url of [
      `${base}/api/agent/uploads/bevel-up_nope`,
      `${base}/api/agent/uploads/bevel-up_nope?filename=${encodeURIComponent('../escape.md')}`,
    ]) {
      const res = await fetch(url, { method: 'POST', body: Buffer.from('x') });
      expect(res.status).toBe(404);
      expect((await json<{ error: string }>(res)).error).toBe(UPLOAD_TOKEN_REFUSAL);
    }
  });

  it('does not read a parameter that merely ENDS in "filename" as the name', async () => {
    const base = await start();
    const { token } = await request(base);
    // `xfilename` is a parameter of its own, and `filename` is its suffix. The
    // name is asked for instead of taken from it.
    const res = await fetch(`${base}/api/agent/uploads/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-disposition': 'inline; xfilename=wrong.md' },
      body: Buffer.from('x'),
    });
    expect(res.status).toBe(400);
    expect((await json<{ error: string }>(res)).error).toContain('filename');
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('asks for a file name when none was given', async () => {
    const base = await start();
    const { token } = await request(base);
    const res = await fetch(`${base}/api/agent/uploads/${token}`, { method: 'POST', body: Buffer.from('x') });
    expect(res.status).toBe(400);
    expect((await json<{ error: string }>(res)).error).toContain('filename');
  });

  it('refuses a file name that is a path', async () => {
    const base = await start();
    const { token } = await request(base);
    const res = await send(base, token, '../escape.md', Buffer.from('x'));
    expect(res.status).toBe(400);
  });

  it('refuses the second of two uploads sent against one token at the same time', async () => {
    const base = await start();
    const { token } = await request(base);
    // Both in flight before either has finished: the token is reserved before
    // the first `await` of the attach, so exactly one of them is accepted and
    // the other meets the one refusal. Without the reservation both stored
    // their bytes and the apply landed whichever finished last.
    const [first, second] = await Promise.all([
      send(base, token, 'first.md', Buffer.from('first')),
      send(base, token, 'second.md', Buffer.from('second')),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 404]);
    expect(await readdir(uploadsDir)).toHaveLength(1);
    // And the file the accepted answer named is the file the apply lands.
    const accepted = first.status === 200 ? first : second;
    const { filename } = await json<{ filename: string }>(accepted);
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Race` });
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Race/${filename}`, outcome: 'created' }]);
    expect(await readFile(join(tempDir, KB_DIR, 'Race', filename), 'utf8')).toBe(filename.replace('.md', ''));
  });

  it('refuses an unknown token before it has read a single byte of the body', async () => {
    const base = await start({ maxBytes: 64 });
    // Over the limit AND against a token that does not exist. The 404 proves
    // the token was judged first: had the body been buffered, the size check
    // inside the read would have answered 413 instead. That ordering is what
    // keeps an invented token from making the process hold the deployment's
    // whole upload limit in memory.
    const res = await fetch(`${base}/api/agent/uploads/bevel-up_invented?filename=big.md`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.alloc(200, 7),
    });
    expect(res.status).toBe(404);
    expect((await json<{ error: string }>(res)).error).toBe(UPLOAD_TOKEN_REFUSAL);
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('keeps a quoted content-disposition name that holds a semicolon', async () => {
    const base = await start();
    const { token } = await request(base);
    const res = await fetch(`${base}/api/agent/uploads/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-disposition': 'attachment; filename="report;final.md"' },
      body: Buffer.from('r'),
    });
    expect(await json<{ filename: string }>(res)).toMatchObject({ filename: 'report;final.md' });
  });

  it('reads the extended content-disposition name, percent-decoded', async () => {
    const base = await start();
    const { token } = await request(base);
    const res = await fetch(`${base}/api/agent/uploads/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-disposition': "attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.md" },
      body: Buffer.from('r'),
    });
    expect(await json<{ filename: string }>(res)).toMatchObject({ filename: 'résumé.md' });
  });

  it('reads the first of the two forms when a content-disposition carries both, as an upload always has', async () => {
    const base = await start();
    for (const [disposition, filename] of [
      [`attachment; filename="resume_.md"; filename*=UTF-8''r%C3%A9sum%C3%A9.md`, 'resume_.md'],
      [`attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.md; filename="resume_.md"`, 'résumé.md'],
    ] as const) {
      const { token } = await request(base);
      const res = await fetch(`${base}/api/agent/uploads/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'content-disposition': disposition },
        body: Buffer.from('r'),
      });
      expect(await json<{ filename: string }>(res), disposition).toMatchObject({ filename });
    }
  });

  it('reads a plain content-disposition name as the name itself, percent signs and all', async () => {
    const base = await start();
    const { token } = await request(base);
    const res = await fetch(`${base}/api/agent/uploads/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-disposition': 'attachment; filename=50%20off.md' },
      body: Buffer.from('r'),
    });
    expect(await json<{ filename: string }>(res)).toMatchObject({ filename: '50%20off.md' });
  });

  it('answers an unexpected failure without quoting the filesystem back', async () => {
    const base = await start();
    const { token } = await request(base);
    // The store's root replaced by a FILE, so the attach's `mkdir` fails with
    // an ENOTDIR whose message carries the absolute path of the staging root —
    // a place the caller is told nothing else about.
    await rm(uploadsDir, { recursive: true, force: true });
    await writeFile(uploadsDir, 'not a directory');
    const res = await send(base, token, 'a.md', Buffer.from('a'));
    expect(res.status).toBe(500);
    expect(await json<{ error: string }>(res)).toEqual({ error: 'Upload failed' });
    // Removed here, because `afterEach` deletes a directory, not a file.
    await rm(uploadsDir, { force: true });
    uploadsDir = '';
  });

  it('refuses a .zip whose bytes are not an archive, while the caller still holds the file', async () => {
    const base = await start();
    const { token } = await request(base);
    const res = await send(base, token, 'broken.zip', Buffer.from('not a zip at all'));
    expect(res.status).toBe(422);
    expect((await json<{ error: string }>(res)).error).toContain('not a readable .zip');
  });
});

describe('apply_file_upload', () => {
  it('lands a zip\'s entries in ONE commit, each created, keeping the folder structure', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'skill.zip', zipOf({
      'SKILL.md': '# My skill\n',
      'references/guide.md': 'guide\n',
      'assets/logo.png': PNG,
    }));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Skills/my-skill` });
    expect(answer.destination).toBe(`${KB_DIR}/Skills/my-skill`);
    expect(answer.total).toBe(3);
    expect(answer.count).toBe(3);
    expect(answer.files.map((f) => f.outcome)).toEqual(['created', 'created', 'created']);
    expect(answer.files.map((f) => f.path).sort()).toEqual([
      `${KB_DIR}/Skills/my-skill/SKILL.md`,
      `${KB_DIR}/Skills/my-skill/assets/logo.png`,
      `${KB_DIR}/Skills/my-skill/references/guide.md`,
    ]);
    // One batch, so one commit for the whole upload.
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(3);
    expect(await readFile(join(tempDir, KB_DIR, 'Skills/my-skill/references/guide.md'), 'utf8')).toBe('guide\n');
  });

  it('lands a single file under the name it was sent with', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'page.html', Buffer.from('<p>hi</p>'));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Pages` });
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Pages/page.html`, outcome: 'created' }]);
    expect(await readFile(join(tempDir, KB_DIR, 'Pages/page.html'), 'utf8')).toBe('<p>hi</p>');
  });

  // Scenario: the zip holds SKILL.md and SKILL.md already exists, `mode` left out.
  it('refuses an existing path with `exists` under the default mode, and lands the others', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR, 'Skills/my-skill'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Skills/my-skill/SKILL.md'), 'mine\n');
    const { token } = await request(base);
    await send(base, token, 'skill.zip', zipOf({ 'SKILL.md': '# new\n', 'extra.md': 'extra\n' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Skills/my-skill` });
    expect(answer.count).toBe(1);
    expect(answer.total).toBe(2);
    expect(outcomeAt(answer, `${KB_DIR}/Skills/my-skill/SKILL.md`)).toMatchObject({
      outcome: 'refused',
      error: 'exists',
    });
    expect(outcomeAt(answer, `${KB_DIR}/Skills/my-skill/extra.md`)).toMatchObject({ outcome: 'created' });
    // The refused path is left exactly as it was.
    expect(await readFile(join(tempDir, KB_DIR, 'Skills/my-skill/SKILL.md'), 'utf8')).toBe('mine\n');
    expect(await readFile(join(tempDir, KB_DIR, 'Skills/my-skill/extra.md'), 'utf8')).toBe('extra\n');
  });

  it('replaces an existing path with `mode: overwrite`', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR, 'Skills/my-skill'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Skills/my-skill/SKILL.md'), 'mine\n');
    const { token } = await request(base);
    await send(base, token, 'skill.zip', zipOf({ 'SKILL.md': '# new\n' }));
    const answer = await apply(base, {
      branch: DRAFT,
      token,
      destination: `${KB_DIR}/Skills/my-skill`,
      mode: 'overwrite',
    });
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Skills/my-skill/SKILL.md`, outcome: 'replaced' }]);
    expect(await readFile(join(tempDir, KB_DIR, 'Skills/my-skill/SKILL.md'), 'utf8')).toBe('# new\n');
  });

  it('`mode: update` refuses a path that does not exist and updates one that does', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR, 'Pages'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Pages/there.md'), 'old\n');
    const { token } = await request(base);
    await send(base, token, 'pair.zip', zipOf({ 'there.md': 'new\n', 'missing.md': 'nope\n' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Pages`, mode: 'update' });
    expect(outcomeAt(answer, `${KB_DIR}/Pages/there.md`)).toMatchObject({ outcome: 'updated' });
    expect(outcomeAt(answer, `${KB_DIR}/Pages/missing.md`)).toMatchObject({
      outcome: 'refused',
      error: 'missing',
    });
    expect(await readFile(join(tempDir, KB_DIR, 'Pages/there.md'), 'utf8')).toBe('new\n');
  });

  it('refuses a mode that is not one of the three', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'a.md', Buffer.from('a'));
    const res = await call(base, 'apply_file_upload', {
      branch: DRAFT,
      token,
      destination: `${KB_DIR}/Pages`,
      mode: 'replace',
    });
    expect(res.status).toBe(400);
  });

  // Scenario: a 40 KB page of unicode escapes, backslashes and quotes — the
  // content a JSON tool parameter cannot carry — lands with its own checksum.
  it('lands an escape-heavy text file byte for byte', async () => {
    const base = await start();
    const line = 'const re = /\\u00e9\\\\[a-z]+"quoted"\\n\\t/g; // "\\u2028" \\\\ \'é中文 \n';
    const page = Buffer.from(line.repeat(Math.ceil(40 * 1024 / line.length)), 'utf8');
    expect(page.byteLength).toBeGreaterThan(40 * 1024);
    const before = sha(page);
    const { token } = await request(base);
    await send(base, token, 'page.html', page);
    await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Pages` });
    const landed = await readFile(join(tempDir, KB_DIR, 'Pages/page.html'));
    expect(sha(landed)).toBe(before);
  });

  it('lands a PNG byte for byte', async () => {
    const base = await start();
    const before = sha(PNG);
    const { token } = await request(base);
    await send(base, token, 'logo.png', PNG);
    await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Pages/assets` });
    const landed = await readFile(join(tempDir, KB_DIR, 'Pages/assets/logo.png'));
    expect(sha(landed)).toBe(before);
    expect(landed.equals(PNG)).toBe(true);
  });

  it('lands a PNG and a text file out of one zip, both with their own checksums', async () => {
    const base = await start();
    const markdown = Buffer.from('Backslashes \\\\ and "quotes" and \\u00e9 as text.\n', 'utf8');
    const { token } = await request(base);
    await send(base, token, 'mixed.zip', zipOf({ 'logo.png': PNG, 'notes.md': markdown }));
    await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Mixed` });
    expect(sha(await readFile(join(tempDir, KB_DIR, 'Mixed/logo.png')))).toBe(sha(PNG));
    expect(sha(await readFile(join(tempDir, KB_DIR, 'Mixed/notes.md')))).toBe(sha(markdown));
  });

  // Scenario: the destination is on a protected branch the caller may not
  // write directly.
  it('lands nothing on a protected branch it may not write, and names the change-request route', async () => {
    const base = await start({ access: denyWritesAtHead(() => true) });
    const { token } = await request(base);
    await send(base, token, 'skill.zip', zipOf({ 'a.md': 'a', 'b.md': 'b' }));
    const res = await call(base, 'apply_file_upload', {
      branch: PROTECTED,
      token,
      destination: `${KB_DIR}/Skills/my-skill`,
    });
    expect(res.status).toBe(403);
    const body = await json<ApplyAnswer & { kind?: string }>(res);
    expect(body.kind).toBe('write-denied');
    expect(body.canPropose).toBe(true);
    expect(body.proposal?.steps.map((s) => s.tool)).toEqual([
      'create_branch',
      'apply_file_upload',
      'open_change_request',
    ]);
    expect(batches).toEqual([]);
    // The token survives a refusal that landed nothing, so the bytes need not
    // be sent again to try a draft branch instead.
    const retry = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Skills/my-skill` });
    expect(retry.count).toBe(2);
  });

  // Scenario: the destination is one the caller may neither write nor read.
  it('refuses a destination the caller may not read for the read, without naming who may write it', async () => {
    const changeGate: IChangeReadGate = {
      judge: async (_ws, _email, wsPath) => ({ allowed: false, unreadable: toKbRelative(wsPath, KB_DIR) ?? wsPath }),
      assertMayChange: async () => undefined,
    };
    const base = await start({ access: denyWritesAtHead(() => true), changeGate });
    const { token } = await request(base);
    await send(base, token, 'skill.zip', zipOf({ 'a.md': 'a' }));
    const res = await call(base, 'apply_file_upload', { branch: PROTECTED, token, destination: `${KB_DIR}/Sealed` });
    expect(res.status).toBe(403);
    const body = await json<ApplyAnswer & { kind?: string; canPropose?: boolean; error?: string }>(res);
    expect(body).toMatchObject({ kind: 'write-denied', canPropose: false });
    expect(body.error).toContain('read access to "Sealed"');
    // The writers a folder's or file's own rules name would say what is there.
    expect(body.error).not.toContain('Eligible');
    expect(body.error).not.toContain('ada@x');
    expect(batches).toEqual([]);
  });

  // Scenario: one entry targets a folder the caller may not write.
  it('refuses the one entry whose own path is denied, and lands the others', async () => {
    const base = await start({ access: denyWritesAtHead((rel) => rel.startsWith('Locked/')) });
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'open.md': 'open', 'Locked/secret.md': 'secret' }));
    const answer = await apply(base, { branch: PROTECTED, token, destination: KB_DIR });
    expect(outcomeAt(answer, `${KB_DIR}/Locked/secret.md`)).toMatchObject({
      outcome: 'refused',
      error: 'write-denied',
    });
    expect(outcomeAt(answer, `${KB_DIR}/Locked/secret.md`)?.message).toContain('Eligible:');
    expect(outcomeAt(answer, `${KB_DIR}/open.md`)).toMatchObject({ outcome: 'created' });
    expect(answer.count).toBe(1);
  });

  // Scenario: the denied path already holds a file, and `mode` is left out.
  it('refuses a path the caller may not write as `write-denied`, not `exists`, so the answer says nothing of a file there', async () => {
    const base = await start({ access: denyWritesAtHead((rel) => rel.startsWith('Locked/')) });
    await mkdir(join(tempDir, KB_DIR, 'Locked'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Locked/secret.md'), 'theirs\n');
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'open.md': 'open', 'Locked/secret.md': 'mine' }));
    const answer = await apply(base, { branch: PROTECTED, token, destination: KB_DIR });
    expect(outcomeAt(answer, `${KB_DIR}/Locked/secret.md`)).toMatchObject({ outcome: 'refused', error: 'write-denied' });
    expect(outcomeAt(answer, `${KB_DIR}/open.md`)).toMatchObject({ outcome: 'created' });
    expect(await readFile(join(tempDir, KB_DIR, 'Locked/secret.md'), 'utf8')).toBe('theirs\n');
  });

  // Scenario: a zip that carries a folder's ignore rules beside its files.
  it('lands a .bevelignore in the same batch as the files beside it', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'team.zip', zipOf({
      'Team/.bevelignore': 'drafts/\n',
      'Team/page.md': 'page',
    }));
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    expect(answer.files.map((f) => f.outcome)).toEqual(['created', 'created']);
    expect(batches).toHaveLength(1);
    expect([...batches[0]].sort()).toEqual([`${KB_DIR}/Team/.bevelignore`, `${KB_DIR}/Team/page.md`]);
    expect(await readFile(join(tempDir, KB_DIR, 'Team/.bevelignore'), 'utf8')).toBe('drafts/\n');
  });

  // Scenario: a zip that carries a file of a name the roles and groups once had at the root.
  // Roles and groups are not files: it lands like any other file.
  it.each(['roles.yaml', 'groups.yaml', 'synced-groups.yaml'])('lands %s at the root like any other file', async (name) => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'ok.md': 'ok', [name]: 'roles: {}\n' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    expect(outcomeAt(answer, `${KB_DIR}/${name}`)).toMatchObject({ outcome: 'created' });
    expect(answer.count).toBe(2);
    expect(await readFile(join(tempDir, KB_DIR, name), 'utf8')).toBe('roles: {}\n');
  });

  it('lands a plugin manifest like any other file', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'plugin.zip', zipOf({ 'plugin.json': '{"name":"team"}\n', 'README.md': 'readme' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Plugins/team` });
    expect(outcomeAt(answer, `${KB_DIR}/Plugins/team/plugin.json`)).toMatchObject({ outcome: 'created' });
    expect(answer.count).toBe(2);
  });

  // Scenario: the zip holds an access.md, which no upload lands.
  it.each([
    { where: 'on a draft, in a new folder', branch: DRAFT, there: false },
    { where: 'on a draft, over the one that is there', branch: DRAFT, there: true },
    { where: 'on a protected branch the caller may write', branch: PROTECTED, there: true },
  ])('lands a zip that holds an access.md without that file ($where), and answers it refused with the one sentence', async ({ branch, there }) => {
    const base = await start();
    const before = '---\nread:\n  - Finance\n---\n';
    if (there) {
      await mkdir(join(tempDir, KB_DIR, 'Team'), { recursive: true });
      await writeFile(join(tempDir, KB_DIR, 'Team/access.md'), before);
    }
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'Team/access.md': '---\nread:\n  - everyone\n---\n', 'Team/page.md': 'page' }));
    const answer = await apply(base, { branch, token, destination: KB_DIR, mode: 'overwrite' });
    expect(outcomeAt(answer, `${KB_DIR}/Team/access.md`)).toMatchObject({
      outcome: 'refused',
      error: 'access-file-not-edited',
      message: ACCESS_FILE_SENTENCE,
    });
    expect(outcomeAt(answer, `${KB_DIR}/Team/page.md`)).toMatchObject({ outcome: 'created' });
    expect(answer.count).toBe(1);
    expect(batches).toEqual([[`${KB_DIR}/Team/page.md`]]);
    // The one on disk is never overwritten, and none is made where none was.
    expect((await readdir(join(tempDir, KB_DIR, 'Team'))).sort()).toEqual(there ? ['access.md', 'page.md'] : ['page.md']);
    if (there) expect(await readFile(join(tempDir, KB_DIR, 'Team/access.md'), 'utf8')).toBe(before);
  });

  it('refuses a single uploaded file named access.md as that path\'s own outcome, and lands nothing', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'access.md', Buffer.from('---\nread:\n  - everyone\n---\n'));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Team` });
    expect(answer.files).toEqual([
      expect.objectContaining({ path: `${KB_DIR}/Team/access.md`, outcome: 'refused', error: 'access-file-not-edited', message: ACCESS_FILE_SENTENCE }),
    ]);
    expect(answer.count).toBe(0);
    // No path was left to land.
    expect(batches.flat()).toEqual([]);
    expect(await readdir(join(tempDir, KB_DIR, 'Team')).catch(() => [])).toEqual([]);
  });

  // Scenario: one entry lands in a folder the caller cannot read.
  it('refuses an entry in a folder the caller cannot read as that entry\'s own outcome, and lands the others', async () => {
    const sealed = { ...allowAll, canRead: async (_w: string, _u: string, rel: string) => !rel.startsWith('Sealed/') } as unknown as IAccessControl;
    const base = await start({ access: sealed });
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'open.md': 'open', 'Sealed/peek.md': 'peek' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    expect(outcomeAt(answer, `${KB_DIR}/Sealed/peek.md`)).toMatchObject({ outcome: 'refused', error: 'write-denied' });
    expect(outcomeAt(answer, `${KB_DIR}/Sealed/peek.md`)?.message).toContain('read access to "Sealed/peek.md"');
    expect(outcomeAt(answer, `${KB_DIR}/open.md`)).toMatchObject({ outcome: 'created' });
    expect(batches).toEqual([[`${KB_DIR}/open.md`]]);
  });

  // Scenario: on a draft, the path in the folder the caller cannot read already holds a file, and `mode` is left out.
  it('refuses a path in a folder the caller cannot read as `write-denied`, not `exists`, when a file is there, and lands the others', async () => {
    const sealed = { ...allowAll, canRead: async (_w: string, _u: string, rel: string) => !rel.startsWith('Sealed/') } as unknown as IAccessControl;
    const base = await start({ access: sealed });
    await mkdir(join(tempDir, KB_DIR, 'Sealed'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Sealed/peek.md'), 'theirs\n');
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'open.md': 'open', 'Sealed/peek.md': 'mine' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    expect(outcomeAt(answer, `${KB_DIR}/Sealed/peek.md`)).toMatchObject({ outcome: 'refused', error: 'write-denied' });
    expect(outcomeAt(answer, `${KB_DIR}/open.md`)).toMatchObject({ outcome: 'created' });
    expect(answer.count).toBe(1);
    expect(await readFile(join(tempDir, KB_DIR, 'Sealed/peek.md'), 'utf8')).toBe('theirs\n');
  });

  it('refuses an access.md in a folder the caller cannot read with the same sentence as anywhere, and lands the others', async () => {
    const sealed = { ...allowAll, canRead: async (_w: string, _u: string, rel: string) => !rel.startsWith('Sealed/') } as unknown as IAccessControl;
    const base = await start({ access: sealed });
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'open.md': 'open', 'Sealed/access.md': '---\nread:\n  - everyone\n---\n' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    // It says nothing about the folder they cannot read.
    expect(outcomeAt(answer, `${KB_DIR}/Sealed/access.md`)).toMatchObject({ outcome: 'refused', message: ACCESS_FILE_SENTENCE });
    expect(outcomeAt(answer, `${KB_DIR}/open.md`)).toMatchObject({ outcome: 'created' });
    expect(batches).toEqual([[`${KB_DIR}/open.md`]]);
  });

  it('refuses an entry that would create the checkout folder\'s own name at the root', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ [`${KB_DIR}/inner.md`]: 'inner', 'ok.md': 'ok' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    expect(outcomeAt(answer, `${KB_DIR}/${KB_DIR}/inner.md`)).toMatchObject({
      outcome: 'refused',
      error: 'reserved-root-name',
    });
    expect(outcomeAt(answer, `${KB_DIR}/ok.md`)).toMatchObject({ outcome: 'created' });
  });

  // Scenario: a zip entry is `../outside.md` or a symbolic link.
  it('refuses an entry that would land outside the destination, and lands the others', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipWithRawNames({
      '../outside.md': 'escaped',
      '/rooted.md': 'rooted',
      'inside.md': 'inside',
    }));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Drop` });
    expect(answer.total).toBe(3);
    expect(answer.count).toBe(1);
    expect(outcomeAt(answer, '../outside.md')).toMatchObject({ outcome: 'refused', error: 'invalid_entry' });
    expect(outcomeAt(answer, '/rooted.md')).toMatchObject({ outcome: 'refused', error: 'invalid_entry' });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/inside.md`)).toMatchObject({ outcome: 'created' });
    // Nothing landed beside the destination.
    expect(await readdir(join(tempDir, KB_DIR, 'Drop'))).toEqual(['inside.md']);
    expect(await readdir(join(tempDir, KB_DIR))).toEqual(['Drop']);
  });

  it('refuses a zip entry that is a symbolic link, and lands the others', async () => {
    const base = await start();
    const { token } = await request(base);
    const zip = new AdmZip();
    zip.addFile('link.md', Buffer.from('../../etc/passwd'));
    // The unix mode a zip records for a symbolic link (`S_IFLNK | 0777`), in
    // the high half of the external attributes.
    const entry = zip.getEntry('link.md');
    if (entry) entry.header.attr = ((0o120000 | 0o777) << 16) >>> 0;
    zip.addFile('real.md', Buffer.from('real'));
    await send(base, token, 'links.zip', zip.toBuffer());
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Drop` });
    expect(outcomeAt(answer, 'link.md')).toMatchObject({ outcome: 'refused', error: 'link' });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/real.md`)).toMatchObject({ outcome: 'created' });
    expect(await readdir(join(tempDir, KB_DIR, 'Drop'))).toEqual(['real.md']);
  });

  it('refuses an entry whose path goes through a symbolic link already on disk', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR, 'Real'), { recursive: true });
    await mkdir(join(tempDir, 'outside'), { recursive: true });
    await symlink(join(tempDir, 'outside'), join(tempDir, KB_DIR, 'Away'), 'dir');
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'Away/x.md': 'away', 'Real/y.md': 'real' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    expect(outcomeAt(answer, `${KB_DIR}/Away/x.md`)).toMatchObject({ outcome: 'refused', error: 'symlink' });
    expect(outcomeAt(answer, `${KB_DIR}/Real/y.md`)).toMatchObject({ outcome: 'created' });
    expect(await readdir(join(tempDir, 'outside'))).toEqual([]);
  });

  // A link is a fact about the folder it sits in, so it is asked after the
  // lock's gates: in a folder the caller cannot read, a path through a link
  // answers as any path there does, and the link is never named.
  it('refuses a path through a link in a folder the caller cannot read as `write-denied`, not `symlink`, and follows no link', async () => {
    const sealed = { ...allowAll, canRead: async (_w: string, _u: string, rel: string) => !rel.startsWith('Sealed/') } as unknown as IAccessControl;
    const base = await start({ access: sealed });
    await mkdir(join(tempDir, KB_DIR, 'Sealed'), { recursive: true });
    await mkdir(join(tempDir, 'outside'), { recursive: true });
    await symlink(join(tempDir, 'outside'), join(tempDir, KB_DIR, 'Sealed/q3'), 'dir');
    await symlink(join(tempDir, 'outside'), join(tempDir, KB_DIR, 'Away'), 'dir');
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'Sealed/q3/x.md': 'q3', 'Sealed/q4/x.md': 'q4', 'Away/y.md': 'away', 'open.md': 'open' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    const linked = outcomeAt(answer, `${KB_DIR}/Sealed/q3/x.md`);
    const plain = outcomeAt(answer, `${KB_DIR}/Sealed/q4/x.md`);
    expect(linked).toMatchObject({ outcome: 'refused', error: 'write-denied' });
    expect(plain).toMatchObject({ outcome: 'refused', error: 'write-denied' });
    // One answer for both: only the path each names differs.
    expect(linked?.message?.replaceAll('q3', 'q4')).toBe(plain?.message);
    // A link in a folder the caller may read is still refused, and nothing goes through it.
    expect(outcomeAt(answer, `${KB_DIR}/Away/y.md`)).toMatchObject({ outcome: 'refused', error: 'symlink' });
    expect(outcomeAt(answer, `${KB_DIR}/open.md`)).toMatchObject({ outcome: 'created' });
    expect(batches).toEqual([[`${KB_DIR}/open.md`]]);
    expect(await readdir(join(tempDir, 'outside'))).toEqual([]);
  });

  it('refuses an entry naming the git folder, and lands the others', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ '.git/config': 'evil', 'fine.md': 'fine' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Drop` });
    expect(outcomeAt(answer, '.git/config')).toMatchObject({ outcome: 'refused', error: 'invalid_entry' });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/fine.md`)).toMatchObject({ outcome: 'created' });
  });

  it('refuses a SINGLE file named after the git folder as that path\'s own outcome', async () => {
    const base = await start();
    const { token } = await request(base);
    // `.git` is a name `validateFilename` accepts, so the upload route lets it
    // through; it reaches the apply as a name of the upload's, not of the
    // call's, so the preflight that reads the caller's arguments never sees it.
    // Judged per path, like every other refusal, rather than failing the whole
    // apply from inside the batch write.
    await send(base, token, '.git', Buffer.from('evil'));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Drop` });
    expect(answer.count).toBe(0);
    expect(outcomeAt(answer, `${KB_DIR}/Drop/.git`)).toMatchObject({
      outcome: 'refused',
      error: 'git-internals',
    });
    expect(batches).toEqual([]);
  });

  it('refuses an entry that CLAIMS more than one commit lands, without inflating it', async () => {
    const base = await start();
    const { token } = await request(base);
    // 200 MB declared, past the 100 MB one file may hold and the 128 MB one
    // commit lands. Judged on the header,
    // before `getData`, because a deflate stream expands by three orders of
    // magnitude and an entry inflated to be measured is an entry already held
    // in memory. The bytes behind this header are a handful.
    const bomb = zipWithDeclaredSize('bomb.md', 'tiny', 200 * 1024 * 1024);
    await send(base, token, 'bomb.zip', bomb);
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Bomb` });
    expect(outcomeAt(answer, 'bomb.md')).toMatchObject({ outcome: 'refused', error: 'too_large' });
    expect(outcomeAt(answer, 'bomb.md')?.message).toContain('one commit');
    expect(batches).toEqual([]);
  });

  it('refuses an entry that CLAIMS more than one file may hold, without inflating it, though the archive is under the total', async () => {
    const base = await start();
    const { token } = await request(base);
    // 100 MB and one byte declared: under the 128 MB the apply lands in one
    // commit, past the 100 MB one file may hold. A handful of bytes behind it.
    await send(base, token, 'big.zip', zipWithDeclaredSize('big.md', 'tiny', 100 * 1024 * 1024 + 1));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Big` });
    expect(outcomeAt(answer, 'big.md')).toMatchObject({ outcome: 'refused', error: 'too_large' });
    expect(outcomeAt(answer, 'big.md')?.message).toContain(`${100 * 1024 * 1024} bytes one file may hold`);
    expect(batches).toEqual([]);
  });

  /**
   * The other way to lie about a size. The archive reader caps an inflation at
   * the size the header declares — but only when that size is above zero, so an
   * entry declaring ZERO passed the check above and was then inflated with no
   * cap at all: four megabytes out of four kilobytes here, tens of gigabytes
   * out of an upload at the limit.
   */
  it('refuses an entry whose header says it is empty and whose stream is not', async () => {
    const base = await start();
    const { token } = await request(base);
    const bomb = zipWithDeclaredSize('bomb.md', 'a'.repeat(4 * 1024 * 1024), 0);
    expect(bomb.byteLength).toBeLessThan(16 * 1024);
    await send(base, token, 'bomb.zip', bomb);
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Bomb` });
    expect(outcomeAt(answer, 'bomb.md')).toMatchObject({ outcome: 'refused', error: 'unreadable_entry' });
    expect(outcomeAt(answer, 'bomb.md')?.message).toContain('declares an empty file');
    expect(answer.count).toBe(0);
    expect(batches).toEqual([]);
  });

  it('lands a file that really is empty', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'empty.md': '', 'full.md': 'x' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Drop` });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/empty.md`)).toMatchObject({ outcome: 'created' });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/full.md`)).toMatchObject({ outcome: 'created' });
  });

  it('refuses the one entry that fails its checksum, and lands the others', async () => {
    const base = await start();
    const { token } = await request(base);
    const archive = zipOf({ 'bad.md': 'this entry will not match its checksum', 'fine.md': 'fine' });
    // The CRC field of the FIRST entry, in both of its headers: 14 bytes into
    // the local one, 16 into the central-directory one. A reader checks one or
    // the other depending on the entry's flags.
    const firstLocal = archive.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const firstCentral = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE((archive.readUInt32LE(firstLocal + 14) ^ 0xffffffff) >>> 0, firstLocal + 14);
    archive.writeUInt32LE((archive.readUInt32LE(firstCentral + 16) ^ 0xffffffff) >>> 0, firstCentral + 16);
    await send(base, token, 'drop.zip', archive);
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Drop` });
    expect(outcomeAt(answer, 'bad.md')).toMatchObject({ outcome: 'refused', error: 'unreadable_entry' });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/fine.md`)).toMatchObject({ outcome: 'created' });
  });

  it('refuses an access.md that fails its checksum as that path\'s own outcome, and lands the rest', async () => {
    const base = await start();
    const { token } = await request(base);
    // `Team/access.md` sorts first, so it is the FIRST entry whose checksum is broken.
    const archive = zipOf({ 'Team/access.md': '---\nread:\n  - Finance\n---\n', 'Team/page.md': 'page' });
    const firstLocal = archive.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const firstCentral = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE((archive.readUInt32LE(firstLocal + 14) ^ 0xffffffff) >>> 0, firstLocal + 14);
    archive.writeUInt32LE((archive.readUInt32LE(firstCentral + 16) ^ 0xffffffff) >>> 0, firstCentral + 16);
    await send(base, token, 'drop.zip', archive);
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    expect(answer.files.find((f) => f.path.endsWith('Team/access.md'))).toMatchObject({ outcome: 'refused' });
    expect(outcomeAt(answer, `${KB_DIR}/Team/page.md`)).toMatchObject({ outcome: 'created' });
    expect(batches).toEqual([[`${KB_DIR}/Team/page.md`]]);
  });

  // Scenario: a zip holds 60 entries.
  it('lists 25 paths with the total, and all of them when asked', async () => {
    const base = await start();
    const { token } = await request(base);
    const entries: Record<string, string> = {};
    for (let i = 0; i < 60; i++) entries[`f${String(i).padStart(2, '0')}.md`] = `file ${i}\n`;
    await send(base, token, 'many.zip', zipOf(entries));
    const cut = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Many` });
    expect(cut.total).toBe(60);
    expect(cut.count).toBe(60);
    expect(cut.files).toHaveLength(25);
    expect(cut.truncated).toBe(true);
    // Every one of the 60 landed, even though only 25 are named.
    expect(await readdir(join(tempDir, KB_DIR, 'Many'))).toHaveLength(60);

    const { token: second } = await request(base);
    await send(base, second, 'many.zip', zipOf(entries));
    const all = await apply(base, {
      branch: DRAFT,
      token: second,
      destination: `${KB_DIR}/Many`,
      mode: 'overwrite',
      all: true,
    });
    expect(all.total).toBe(60);
    expect(all.files).toHaveLength(60);
    expect(all.truncated).toBeUndefined();
  });

  it('drops a macOS archive\'s sidecar entries without reporting them', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'mac.zip', zipOf({
      '__MACOSX/._SKILL.md': 'junk',
      '.DS_Store': 'junk',
      'SKILL.md': '# real\n',
    }));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Drop` });
    expect(answer.total).toBe(1);
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Drop/SKILL.md`, outcome: 'created' }]);
  });

  // The archive `unzip-lands-as-one-commit.test.ts` extracts too: 5,000
  // metadata entries, which the archive's order puts before three files, so a
  // cap that counted the metadata would refuse every file.
  it('lands 3 files beside 5,000 macOS metadata entries whole: the metadata counts toward no cap', async () => {
    const base = await start();
    const { token } = await request(base);
    const zip = new AdmZip();
    for (let i = 0; i < 5_000; i++) zip.addFile(`__MACOSX/Mac/._f${String(i).padStart(4, '0')}.md`, Buffer.from('junk'));
    for (let i = 0; i < 3; i++) zip.addFile(`Mac/f${i}.md`, Buffer.from(`${i}\n`));
    await send(base, token, 'mac.zip', zip.toBuffer());
    const answer = await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    const landed = [0, 1, 2].map((i) => `${KB_DIR}/Mac/f${i}.md`);
    expect(answer.files).toEqual(landed.map((path) => ({ path, outcome: 'created' })));
    expect(answer.total).toBe(3);
    expect(batches).toEqual([landed]);
  });

  // Today's outcome, kept: an earlier entry of the same upload counts as
  // existing, as in `write_files`, so `create` refuses the second and
  // `overwrite` lands both in the one batch, the later bytes on disk.
  it('judges the second entry of a path the archive carries twice as a path that exists', async () => {
    const base = await start();
    const { token } = await request(base);
    /** Two entries of one name (`addFile` replaces a name it already has, so each is renamed after). */
    const twice = (): Buffer => {
      const zip = new AdmZip();
      zip.addFile('one', Buffer.from('first')).entryName = 'dup.md';
      zip.addFile('two', Buffer.from('second')).entryName = 'dup.md';
      return zip.toBuffer();
    };
    await send(base, token, 'twice.zip', twice());
    const created = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Drop` });
    expect(created.files).toEqual([
      { path: `${KB_DIR}/Drop/dup.md`, outcome: 'created' },
      { path: `${KB_DIR}/Drop/dup.md`, outcome: 'refused', error: 'exists', message: expect.any(String) },
    ]);
    expect(await readFile(join(tempDir, KB_DIR, 'Drop/dup.md'), 'utf8')).toBe('first');

    const { token: again } = await request(base);
    await send(base, again, 'twice.zip', twice());
    const overwritten = await apply(base, { branch: DRAFT, token: again, destination: `${KB_DIR}/Drop`, mode: 'overwrite' });
    expect(overwritten.files).toEqual([
      { path: `${KB_DIR}/Drop/dup.md`, outcome: 'replaced' },
      { path: `${KB_DIR}/Drop/dup.md`, outcome: 'replaced' },
    ]);
    expect(batches.at(-1)).toEqual([`${KB_DIR}/Drop/dup.md`, `${KB_DIR}/Drop/dup.md`]);
    expect(await readFile(join(tempDir, KB_DIR, 'Drop/dup.md'), 'utf8')).toBe('second');
  });

  it('ignores a directory entry at the path of a file entry, as it ignores every directory entry, and lands the file', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'doc.zip', zipOf({ Doc: 'a file', 'Doc/': '' }));
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Drop` });
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Drop/Doc`, outcome: 'created' }]);
    expect(answer.total).toBe(1);
  });

  it('refuses a destination that is a file, not a folder', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'page.md'), 'page');
    const { token } = await request(base);
    await send(base, token, 'a.md', Buffer.from('a'));
    const res = await call(base, 'apply_file_upload', {
      branch: DRAFT,
      token,
      destination: `${KB_DIR}/page.md`,
    });
    expect(res.status).toBe(409);
    expect((await json<{ error: string }>(res)).error).toContain('is a file, not a folder');
  });

  it('refuses a destination outside the repository', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'a.md', Buffer.from('a'));
    // The normaliser PLACES an unprefixed path under the checkout, so the
    // refusal is about one that cannot be rescued by any spelling.
    const res = await call(base, 'apply_file_upload', {
      branch: DRAFT,
      token,
      destination: `${KB_DIR}/../beside`,
    });
    expect(res.status).toBe(400);
    expect(batches).toEqual([]);
  });

  it('refuses an apply with no token at all', async () => {
    const base = await start();
    const res = await call(base, 'apply_file_upload', { branch: DRAFT, destination: KB_DIR });
    expect(res.status).toBe(400);
  });

  it('refuses a token whose bytes were never sent', async () => {
    const base = await start();
    const { token } = await request(base);
    const res = await call(base, 'apply_file_upload', { branch: DRAFT, token, destination: KB_DIR });
    expect(res.status).toBe(404);
    expect((await json<{ error: string }>(res)).error).toBe(UPLOAD_TOKEN_REFUSAL);
  });
});

describe('a single file too large to hold in memory', () => {
  const SPACE = '11111111-1111-4111-8111-111111111111';
  const LIMIT = 200 * 1024 * 1024;
  /** Just over what is held: 50 MB and a little, its start and end told apart from its middle. */
  const master = (): Buffer => {
    const bytes = Buffer.alloc(MAX_UPLOAD_BYTES + 4096, 7);
    bytes.write('8BPS', 0);
    bytes.write('the end', bytes.byteLength - 7);
    return bytes;
  };
  /** A file storage over a bucket in memory, as `WorkspaceService.incomingFileAt` answers one for a path of a space. */
  const storageFor = (bucket: MemoryObjectStore) => {
    const storage = new FileStorage(bucket, 0, LIMIT);
    const asked: Array<{ workspaceId: string; wsPath: string; size: number }> = [];
    const kept: StoredFile[] = [];
    const incomingFileAt: WorkspaceService['incomingFileAt'] = async (workspaceId, wsPath, size) => {
      asked.push({ workspaceId, wsPath, size });
      return {
        keep: async (file) => {
          const stored = await storage.keepFrom(SPACE, file, null);
          kept.push(stored);
          return {
            file: stored,
            line: Buffer.from(storedFileText(stored), 'utf-8'),
            naming: (write) => namingStored(stored, write),
            discard: () => storage.discard(SPACE, stored),
          };
        },
      };
    };
    return { storage, asked, kept, incomingFileAt };
  };

  it('is sent on to the file storage from where it arrived, and its address lands in its place', async () => {
    const bucket = new MemoryObjectStore(true);
    const { storage, asked, kept, incomingFileAt } = storageFor(bucket);
    const base = await start({ maxBytes: LIMIT, incomingFileAt });
    const bytes = master();
    const { token } = await request(base);
    expect((await send(base, token, 'master.psd', bytes)).status).toBe(200);

    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Masters` });
    expect(answer).toMatchObject({ count: 1, total: 1, files: [{ path: `${KB_DIR}/Masters/master.psd`, outcome: 'created' }] });
    expect(asked).toEqual([{ workspaceId: encodeURIComponent(DRAFT), wsPath: `${KB_DIR}/Masters/master.psd`, size: bytes.byteLength }]);
    // The storage has the file, byte for byte, and was never handed it whole.
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ size: bytes.byteLength, sha256: sha(bytes) });
    expect((await storage.bytesOf(kept[0]!)).equals(bytes)).toBe(true);
    expect(bucket.mostHeld).toBeLessThan(1024 * 1024);
    // What the batch landed is the file's address, as the write it was kept for.
    expect(await readFile(join(tempDir, KB_DIR, 'Masters', 'master.psd'), 'utf8')).toBe(storedFileText(kept[0]!));
    expect(landedNamed).toEqual([true]);
    // The token is spent and what it held on the disk is gone.
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('is not sent to the storage when the mode refuses its path, and is given up when its path is refused under the lock', async () => {
    const bucket = new MemoryObjectStore(true);
    const { incomingFileAt } = storageFor(bucket);
    const denyDrop: IAccessControl = { ...allowAll, canRead: async (_ws, _email, rel) => !rel.startsWith('Sealed/') };
    const base = await start({ maxBytes: LIMIT, incomingFileAt, access: denyDrop });
    await mkdir(join(tempDir, KB_DIR, 'Masters'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Masters', 'master.psd'), 'already here');

    const first = await request(base);
    await send(base, first.token, 'master.psd', master());
    const exists = await apply(base, { branch: DRAFT, token: first.token, destination: `${KB_DIR}/Masters` });
    expect(exists).toMatchObject({ count: 0, files: [{ outcome: 'refused', error: 'exists' }] });
    // Refused before a byte of it went to the bucket.
    expect(bucket.mostHeld).toBe(0);
    expect(bucket.keys()).toEqual([]);

    const second = await request(base);
    await send(base, second.token, 'master.psd', master());
    const sealed = await apply(base, { branch: DRAFT, token: second.token, destination: `${KB_DIR}/Sealed` });
    expect(sealed).toMatchObject({ count: 0, files: [{ outcome: 'refused' }] });
    // It was sent (the lock's gates are asked only under the lock), and nothing names it: it is gone again.
    expect(bucket.mostHeld).toBeGreaterThan(0);
    expect(bucket.keys()).toEqual([]);
    expect(landedNamed).toEqual([]);
    expect(await readFile(join(tempDir, KB_DIR, 'Masters', 'master.psd'), 'utf8')).toBe('already here');
  });

  it('is given up when the batch fails whole, and the token can be applied again', async () => {
    const bucket = new MemoryObjectStore(false);
    const { kept, incomingFileAt } = storageFor(bucket);
    const base = await start({ maxBytes: LIMIT, incomingFileAt });
    const { token } = await request(base);
    await send(base, token, 'master.psd', master());
    lockHeldBy = 'Mara';
    expect((await call(base, 'apply_file_upload', { branch: DRAFT, token, destination: `${KB_DIR}/Masters` })).status).not.toBe(200);
    expect(kept).toHaveLength(1);
    expect(bucket.keys()).toEqual([]);
    // Nothing landed and nothing was answered, so the bytes are still there to apply.
    lockHeldBy = undefined;
    expect((await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Masters` })).count).toBe(1);
    expect(bucket.keys()).toEqual([kept[1]!.key]);
  });

  it('is read whole, as before, where the files of its path are not kept in a file storage', async () => {
    const base = await start({ maxBytes: LIMIT });
    const bytes = master();
    const { token } = await request(base);
    await send(base, token, 'master.psd', bytes);
    expect((await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Masters` })).count).toBe(1);
    expect((await readFile(join(tempDir, KB_DIR, 'Masters', 'master.psd'))).equals(bytes)).toBe(true);
    expect(landedNamed).toEqual([false]);
  });

  it('a zip is opened in memory, so an archive has a limit of its own, said before its bytes are read', async () => {
    const base = await start({ maxBytes: 20 * 1024 * 1024 * 1024 });
    // The store's own verdict: a file of that size may come, an archive may not.
    expect(uploads.tooLarge('master.psd', ZIP_UPLOAD_MAX_BYTES + 1)).toBeNull();
    expect(uploads.tooLarge('masters.ZIP', ZIP_UPLOAD_MAX_BYTES + 1)).toContain('archive');
    expect(uploads.tooLarge('masters.zip', ZIP_UPLOAD_MAX_BYTES)).toBeNull();
    expect(uploads.tooLarge('master.psd', 20 * 1024 * 1024 * 1024 + 1)).toContain('upload limit');
    // The route, told the length ahead: refused with the connection closed, and no byte waited for.
    const { token } = await request(base);
    const { port } = new URL(base);
    const refused = await new Promise<{ status: number; connection: string | undefined; body: string }>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, method: 'POST', path: `/api/agent/uploads/${encodeURIComponent(token)}?filename=masters.zip`, headers: { 'content-length': String(ZIP_UPLOAD_MAX_BYTES + 1) } },
        (res) => {
          let body = '';
          res.on('data', (chunk: Buffer) => (body += chunk.toString()));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, connection: res.headers.connection, body }));
        },
      );
      req.on('error', reject);
      // The headers alone: the sender has not sent a byte of the body yet.
      req.flushHeaders();
    });
    expect(refused.status).toBe(413);
    expect(refused.connection).toBe('close');
    expect(refused.body).toContain('archive');
    // The token took nothing, and is still good for a file.
    expect((await send(base, token, 'small.md', Buffer.from('hello'))).status).toBe(200);
  });
});

describe('a token is good once, for one user, for a limited time', () => {
  it('is refused the second time it is applied', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'a.md', Buffer.from('a'));
    expect((await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/One` })).count).toBe(1);
    const second = await call(base, 'apply_file_upload', {
      branch: DRAFT,
      token,
      destination: `${KB_DIR}/Two`,
      mode: 'overwrite',
    });
    expect(second.status).toBe(404);
    expect((await json<{ error: string }>(second)).error).toBe(UPLOAD_TOKEN_REFUSAL);
    expect(await readdir(join(tempDir, KB_DIR))).toEqual(['One']);
  });

  it('is spent by an apply whose commit lands and whose push needs resolution', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'a.md', Buffer.from('a'));
    pushNeedsResolution = true;
    const first = await call(base, 'apply_file_upload', { branch: DRAFT, token, destination: `${KB_DIR}/One` });
    expect(first.status).toBe(409);
    expect((await json<{ kind?: string }>(first)).kind).toBe('push-needs-resolution');
    expect(await readFile(join(tempDir, KB_DIR, 'One/a.md'), 'utf8')).toBe('a');
    pushNeedsResolution = false;
    // Landed, so a retry is the token used twice, not a second landing elsewhere.
    const second = await call(base, 'apply_file_upload', { branch: DRAFT, token, destination: `${KB_DIR}/Two` });
    expect(second.status).toBe(404);
    expect((await json<{ error: string }>(second)).error).toBe(UPLOAD_TOKEN_REFUSAL);
    expect(await readdir(join(tempDir, KB_DIR))).toEqual(['One']);
  });

  it('survives an apply refused because someone else holds one of its paths: a 409 naming it, nothing landed', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'drop.zip', zipOf({ 'a.md': 'a', 'b.md': 'b' }));
    lockHeldBy = 'Bo';
    const held = await call(base, 'apply_file_upload', { branch: DRAFT, token, destination: `${KB_DIR}/Held` });
    expect(held.status).toBe(409);
    expect(await json<{ kind?: string; path?: string }>(held)).toMatchObject({ kind: 'path-held', path: `${KB_DIR}/Held/a.md` });
    expect(batches).toEqual([]);
    await expect(readdir(join(tempDir, KB_DIR, 'Held'))).rejects.toThrow();
    lockHeldBy = undefined;
    expect((await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Held` })).count).toBe(2);
  });

  it('deletes the stored bytes once it has been applied', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'a.md', Buffer.from('a'));
    expect(await readdir(uploadsDir)).toHaveLength(1);
    await apply(base, { branch: DRAFT, token, destination: KB_DIR });
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('is refused when another user presents it, saying nothing about whether it exists', async () => {
    const owner = await start({ userId: 'owner', userEmail: 'owner@x' });
    const { token } = await request(owner);
    await send(owner, token, 'a.md', Buffer.from('a'));
    // A second caller on the SAME server's store — a different connection key.
    const stranger = await start({ userId: 'stranger', userEmail: 'stranger@x', store: uploads });
    const refused = await call(stranger, 'apply_file_upload', {
      branch: DRAFT,
      token,
      destination: `${KB_DIR}/Theirs`,
    });
    expect(refused.status).toBe(404);
    const { error } = await json<{ error: string }>(refused);
    expect(error).toBe(UPLOAD_TOKEN_REFUSAL);
    // Says nothing about whether the token exists — the same sentence an
    // invented token gets, so a stranger learns nothing from the difference.
    const invented = await call(stranger, 'apply_file_upload', {
      branch: DRAFT,
      token: 'bevel-up_invented',
      destination: `${KB_DIR}/Theirs`,
    });
    expect((await json<{ error: string }>(invented)).error).toBe(error);
    expect(batches).toEqual([]);
    // And the stranger's attempt did not spend it: the owner still can.
    expect((await apply(owner, { branch: DRAFT, token, destination: `${KB_DIR}/Mine` })).count).toBe(1);
  });

  it('is refused once it has expired, and the stored upload is gone', async () => {
    // A TTL comfortably longer than the two HTTP round-trips below: at 30ms a
    // loaded machine could expire the token mid-`send`, and the test would
    // fail on an upload that was never stored rather than on the expiry it is
    // about.
    const base = await start({ ttlMs: 1_000 });
    const { token } = await request(base);
    await send(base, token, 'a.md', Buffer.from('a'));
    expect(await readdir(uploadsDir)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 1_500));
    const res = await call(base, 'apply_file_upload', { branch: DRAFT, token, destination: KB_DIR });
    expect(res.status).toBe(404);
    expect((await json<{ error: string }>(res)).error).toBe(UPLOAD_TOKEN_REFUSAL);
    // The refusal drops the record and starts the delete without awaiting it,
    // so a sweep run straight after no longer names the file and leaves it to
    // that delete. Wait for the delete to land, under a deadline, instead of
    // racing it: a readdir taken mid-`rm` failed CI on PR #457.
    await uploads.sweepNow();
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline && (await readdir(uploadsDir)).length > 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('deletes an upload nobody applied, on its own, when the token expires', async () => {
    // The periodic sweep, started before the first token is issued so the
    // store's own default interval does not win the race.
    // The TTL has the same margin over the round-trips as above; the sweep
    // interval stays short, and the deadline loop below is what makes the
    // sweep-side timing robust once the send has landed.
    const base = await start({ ttlMs: 1_000, sweepEveryMs: 10 });
    const { token } = await request(base);
    await send(base, token, 'forgotten.zip', zipOf({ 'a.md': 'a' }));
    expect(await readdir(uploadsDir)).toHaveLength(1);
    const deadline = Date.now() + 6_500;
    while (Date.now() < deadline && (await readdir(uploadsDir)).length > 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(await readdir(uploadsDir)).toEqual([]);
    expect((await call(base, 'apply_file_upload', { branch: DRAFT, token, destination: KB_DIR })).status).toBe(404);
  });
});

describe('the sweep', () => {
  it('leaves alone the bytes of a token issued while it was listing the directory', async () => {
    // THE WINDOW, HELD OPEN. Whether a sweep running alongside a brand-new
    // upload deletes its bytes turns on the order of two steps — the listing
    // of the staging root, and the set of ids the live records hold — and in
    // production the gap between them is a filesystem round-trip no test can
    // time. So the listing is the seam: this one is paused on its way in, a
    // whole token-issue-and-upload happens inside the pause, and only then is
    // the directory read and the live set taken.
    //
    // That ordering is what makes this a test and not a hope. A sweep that
    // took its live set BEFORE listing would have taken it before the second
    // record existed, then listed a directory holding the second file, and
    // deleted bytes whose sender had just been answered "received".
    let reached: () => void = () => undefined;
    const listing = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release: () => void = () => undefined;
    let barrier: Promise<void> | null = null;
    const base = await start({
      listRoot: async (root) => {
        if (barrier !== null) {
          const held = barrier;
          barrier = null; // one-shot: only the sweep this test arms is held
          reached();
          await held;
        }
        return readdir(root);
      },
    });
    const first = await request(base);
    await send(base, first.token, 'first.md', Buffer.from('first'));

    barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sweeping = uploads.sweepNow();
    await listing;
    const second = await request(base);
    const landed = await send(base, second.token, 'second.md', Buffer.from('second'));
    release();
    await sweeping;

    expect(landed.status).toBe(200);
    expect(await readdir(uploadsDir)).toHaveLength(2);
    // And both are still applicable — the sweep took neither record with it.
    expect((await apply(base, { branch: DRAFT, token: first.token, destination: `${KB_DIR}/A` })).count).toBe(1);
    expect((await apply(base, { branch: DRAFT, token: second.token, destination: `${KB_DIR}/B` })).count).toBe(1);
  });

  /** An upload whose body takes `ms` to arrive, against a token of its own. */
  const slowUpload = async (base: string, ms: number): Promise<{ token: string; res: Response }> => {
    const { token } = await request(base);
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        await new Promise((r) => setTimeout(r, ms));
        controller.enqueue(new Uint8Array([4, 5, 6]));
        controller.close();
      },
    });
    const res = await fetch(`${base}/api/agent/uploads/${encodeURIComponent(token)}?filename=slow.bin`, {
      method: 'POST',
      body,
      // Node's fetch requires this for a streamed request body.
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    return { token, res };
  };

  it('keeps an upload whose token expired while the body was still arriving, and lands it when it is applied soon after', async () => {
    // The TTL passes mid-request, and the periodic sweep fires inside it: a
    // file of several gigabytes takes longer to arrive than a token lives.
    // What arrived is received, and may be applied for a third of the
    // token's life from its arrival, so the answer is a success the sender
    // can use and never one it could do nothing with.
    const base = await start({ ttlMs: 1_500, sweepEveryMs: 20 });
    const { token, res } = await slowUpload(base, 1_800);
    expect(res.status).toBe(200);
    expect(await json<{ bytes: number }>(res)).toMatchObject({ filename: 'slow.bin', bytes: 6 });
    expect(await readdir(uploadsDir)).toHaveLength(1);
    expect((await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Slow` })).count).toBe(1);
    expect((await readFile(join(tempDir, KB_DIR, 'Slow', 'slow.bin'))).equals(Buffer.from([1, 2, 3, 4, 5, 6]))).toBe(true);
  });

  it('deletes such an upload when nobody applies it in that time', async () => {
    const base = await start({ ttlMs: 300, sweepEveryMs: 20 });
    const { token, res } = await slowUpload(base, 500);
    expect(res.status).toBe(200);
    // A third of the token's life after the last byte, and the sweep after it.
    await new Promise((r) => setTimeout(r, 300));
    await sweeper?.stop();
    expect(await readdir(uploadsDir)).toEqual([]);
    expect((await call(base, 'apply_file_upload', { branch: DRAFT, token, destination: `${KB_DIR}/Slow` })).status).not.toBe(200);
  });

  it('leaves the bytes an apply is holding alone, even past the expiry', async () => {
    const base = await start({ ttlMs: 1_000 });
    const { token } = await request(base);
    await send(base, token, 'slow.md', Buffer.from('slow'));
    // Exactly what an apply holds while it resolves the branch, reads the
    // bytes, judges every path and commits — work that can outlast a token
    // whose TTL was nearly up when it started. A sweep that deleted the source
    // here would make the commit land short with nothing saying why.
    const claimed = await uploads.claim(token, 'u');
    await new Promise((r) => setTimeout(r, 1_200));
    await uploads.sweepNow();
    expect(await readFile(claimed.absolutePath, 'utf8')).toBe('slow');
    // And a second apply arriving meanwhile still finds the token unusable.
    await expect(uploads.claim(token, 'u')).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
    // Released without landing anything, the claim is gone and so are the bytes.
    await uploads.release(token);
    await uploads.sweepNow();
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('takes the bytes a dead process left behind long ago, and nothing a live token names', async () => {
    const base = await start();
    // A file no record names, older than any token could still be good for:
    // what a process that died between an upload and its apply leaves.
    const orphan = join(uploadsDir, 'upload-from-a-dead-process');
    await mkdir(uploadsDir, { recursive: true });
    await writeFile(orphan, 'orphan');
    const longAgo = new Date(Date.now() - 60 * 60 * 1000);
    await utimes(orphan, longAgo, longAgo);
    const { token } = await request(base);
    await uploads.sweepNow();
    expect(await readdir(uploadsDir)).toEqual([]);
    // The token issued alongside it is untouched — the sweep reclaims by what
    // the live records do NOT name.
    expect((await send(base, token, 'a.md', Buffer.from('a'))).status).toBe(200);
  });

  /**
   * A release from before the records were shared kept them in one process's
   * memory, and during an upgrade such a process may still be running beside
   * this one over the same staging directory: its uploads are files no record
   * here names. A sweep that deleted those at once would take away bytes
   * somebody had just been told were received, from under the apply about to
   * land them.
   */
  it('leaves alone a fresh file it has no record of: it may be another process\'s upload', async () => {
    const base = await start();
    await mkdir(uploadsDir, { recursive: true });
    await writeFile(join(uploadsDir, 'upload-another-process-just-received'), 'theirs');
    await request(base);
    await uploads.sweepNow();
    expect(await readdir(uploadsDir)).toEqual(['upload-another-process-just-received']);
  });

  it('deletes nothing once it is told to stop, even what it would otherwise take', async () => {
    await start();
    await mkdir(uploadsDir, { recursive: true });
    const orphan = join(uploadsDir, 'upload-old-enough-to-go');
    await writeFile(orphan, 'old');
    const longAgo = new Date(Date.now() - 60 * 60 * 1000);
    await utimes(orphan, longAgo, longAgo);
    const stop = new AbortController();
    stop.abort();
    await uploads.sweepNow(stop.signal);
    expect(await readdir(uploadsDir)).toEqual(['upload-old-enough-to-go']);
    // The same sweep, not stopped, takes it.
    await uploads.sweepNow();
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('deletes nothing after a stop that lands while it is judging a record', async () => {
    uploadsDir = await mkdtemp(join(tmpdir(), 'uploads-stop-'));
    const stop = new AbortController();
    let sweeping = false;
    const store = new AgentUploadStore({
      accountExists: everyAccount,
      // The stop arrives while the sweep waits for the record store.
      shared: interruptingSharedState('update', () => {
        if (sweeping) stop.abort();
      }),
      locks: new MemoryKeyedLock(),
      root: uploadsDir,
      publicBaseUrl: PUBLIC_BASE,
      tokenPrefix: 'bevel-up_',
      ttlMs: 30,
    });
    const { token } = await store.issue({ id: 'u' });
    await store.receive(
      token,
      'a.md',
      (async function* () {
        yield Buffer.from('bytes');
      })(),
    );
    await new Promise((r) => setTimeout(r, 60));

    sweeping = true;
    await store.sweepNow(stop.signal);

    expect(stop.signal.aborted).toBe(true);
    expect(await readdir(uploadsDir)).toHaveLength(1);
  });

  it('declares its sweep as a job that runs once across the deployment', async () => {
    await start();
    expect(uploads.jobs().map(({ name, runs, everyMs }) => ({ name, runs, everyMs }))).toEqual([
      { name: 'agent-upload-sweep', runs: 'once', everyMs: 60_000 },
    ]);
  });
});

describe('with several server-workers', () => {
  /** Two workers' stores: their own objects, over the records and the staging folder they share. */
  async function twoWorkers(
    options: { ttlMs?: number; maxOpenPerUser?: number } = {},
  ): Promise<{ a: AgentUploadStore; b: AgentUploadStore }> {
    uploadsDir = await mkdtemp(join(tmpdir(), 'uploads-two-'));
    const shared = new MemorySharedState();
    const locks = new MemoryKeyedLock();
    const make = (): AgentUploadStore =>
      new AgentUploadStore({ accountExists: everyAccount, shared, locks, root: uploadsDir, publicBaseUrl: PUBLIC_BASE, tokenPrefix: 'bevel-up_', ...options });
    return { a: make(), b: make() };
  }

  /**
   * The limit is one limit for the user. Counting and minting are two steps
   * over records both workers read; asked of both at the same moment, each
   * would count before the other had minted and both would let the user past.
   */
  it('one user asking both workers at once is held to the limit', async () => {
    const { a, b } = await twoWorkers({ maxOpenPerUser: 3 });
    const asked = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? a : b).issue({ id: 'user-1' })),
    );
    expect(asked.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    const refused = asked.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(refused).toHaveLength(9);
    expect(refused.every((r) => (r.reason as { status?: number }).status === 429)).toBe(true);
    // Another user is not counted with them.
    await expect(a.issue({ id: 'user-2' })).resolves.toMatchObject({ token: expect.any(String) });
  });
  async function* bytes(text: string): AsyncIterable<Buffer> {
    yield Buffer.from(text);
  }

  it('a token issued by one worker takes its bytes on a second and is applied on a third request, anywhere', async () => {
    const { a, b } = await twoWorkers();
    const { token } = await a.issue({ id: 'u' });
    await b.assertOpen(token);
    expect(await b.receive(token, 'a.md', bytes('hello'))).toMatchObject({ filename: 'a.md', bytes: 5, kind: 'file' });
    const claimed = await a.claim(token, 'u');
    expect(await readFile(claimed.absolutePath, 'utf8')).toBe('hello');
    await b.consume(token);
    expect(await readdir(uploadsDir)).toEqual([]);
    await expect(a.claim(token, 'u')).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
  });

  it('erasing an account removes its uploads on every worker, bytes included, and nobody else\'s', async () => {
    const { a, b } = await twoWorkers();
    const erased = await a.issue({ id: 'erased' });
    const kept = await a.issue({ id: 'kept' });
    await a.receive(erased.token, 'payslip.pdf', bytes('theirs'));
    await b.receive(kept.token, 'notes.md', bytes('mine'));

    // Asked of the worker that issued neither's bytes: the records are shared.
    await agentTransferErasure([b]).before({ userId: 'erased' });

    await expect(a.claim(erased.token, 'erased')).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
    expect(await readdir(uploadsDir)).toHaveLength(1);
    expect(await readFile((await a.claim(kept.token, 'kept')).absolutePath, 'utf8')).toBe('mine');
    // And once more after the account is gone, for what landed meanwhile.
    const late = await a.issue({ id: 'erased' });
    const after = await agentTransferErasure([b]).inTransaction(undefined, { userId: 'erased' });
    await after();
    await expect(a.assertOpen(late.token)).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
  });

  it('a token asked for after its account was erased is not minted, and one being minted is removed by the erasure', async () => {
    uploadsDir = await mkdtemp(join(tmpdir(), 'uploads-erase-fence-'));
    const shared = new MemorySharedState();
    const accounts = new Set(['erased']);
    let answerAccount: ((exists: boolean) => void) | undefined;
    let holdNext = false;
    let askedNow: () => void = () => undefined;
    const store = new AgentUploadStore({
      shared,
      locks: new MemoryKeyedLock(),
      root: uploadsDir,
      publicBaseUrl: PUBLIC_BASE,
      tokenPrefix: 'bevel-up_',
      accountExists: (id) => {
        if (!holdNext) return Promise.resolve(accounts.has(id));
        holdNext = false;
        return new Promise<boolean>((resolve) => {
          answerAccount = resolve;
          askedNow();
        });
      },
    });

    // One being minted when the erasure arrives: the erasure waits, then removes it.
    holdNext = true;
    const whenAsked = new Promise<void>((resolve) => (askedNow = resolve));
    const minting = store.issue({ id: 'erased' });
    await whenAsked;
    let erased = false;
    const erasure = store.forgetUser('erased').then(() => (erased = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(erased).toBe(false);
    answerAccount!(true);
    const { token } = await minting;
    await erasure;
    await expect(store.assertOpen(token)).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
    expect(await shared.store({ name: 'agent-upload-records' }).entries()).toEqual([]);

    // One asked for after the account is gone: refused, and nothing is recorded.
    accounts.delete('erased');
    await expect(store.issue({ id: 'erased' })).rejects.toMatchObject({ status: 403 });
    expect(await shared.store({ name: 'agent-upload-records' }).entries()).toEqual([]);
  });

  it('the sweep removes what an erasure that was cut short left behind, and nobody else\'s', async () => {
    uploadsDir = await mkdtemp(join(tmpdir(), 'uploads-erase-cut-'));
    const accounts = new Set(['erased', 'kept']);
    const store = new AgentUploadStore({
      shared: new MemorySharedState(),
      locks: new MemoryKeyedLock(),
      root: uploadsDir,
      publicBaseUrl: PUBLIC_BASE,
      tokenPrefix: 'bevel-up_',
      accountExists: async (id) => accounts.has(id),
    });
    const theirs = await store.issue({ id: 'erased' });
    const kept = await store.issue({ id: 'kept' });
    await store.receive(theirs.token, 'payslip.pdf', bytes('theirs'));
    await store.receive(kept.token, 'notes.md', bytes('mine'));
    // Both uploads are on disk: what the sweep removes below was really there.
    expect(await readdir(uploadsDir)).toHaveLength(2);

    // The account goes; the erasure's last pass, which would have removed its upload, never ran.
    accounts.delete('erased');
    await store.sweepNow();

    await expect(store.claim(theirs.token, 'erased')).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
    expect(await readdir(uploadsDir)).toHaveLength(1);
    expect(await readFile((await store.claim(kept.token, 'kept')).absolutePath, 'utf8')).toBe('mine');
  });

  it('a sweep told to stop while it removes a gone account\'s uploads deletes nothing after that', async () => {
    uploadsDir = await mkdtemp(join(tmpdir(), 'uploads-erase-stop-'));
    const accounts = new Set(['erased']);
    const stop = new AbortController();
    let sweeping = false;
    const store = new AgentUploadStore({
      // The stop arrives as the first of the account's records is taken.
      shared: interruptingSharedState('take', () => {
        if (sweeping) stop.abort();
      }),
      locks: new MemoryKeyedLock(),
      root: uploadsDir,
      publicBaseUrl: PUBLIC_BASE,
      tokenPrefix: 'bevel-up_',
      accountExists: async (id) => accounts.has(id),
    });
    const first = await store.issue({ id: 'erased' });
    const second = await store.issue({ id: 'erased' });
    await store.receive(first.token, 'a.pdf', bytes('a'));
    await store.receive(second.token, 'b.pdf', bytes('b'));

    accounts.delete('erased');
    sweeping = true;
    await store.sweepNow(stop.signal);
    sweeping = false;

    expect(stop.signal.aborted).toBe(true);
    // No bytes went: not those of the record that was taken, nor the other's.
    expect(await readdir(uploadsDir)).toHaveLength(2);
    // The next sweep, not stopped, finishes the account.
    await store.sweepNow();
    await expect(store.assertOpen(second.token)).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
    await expect(store.assertOpen(first.token)).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
  });

  it('a sweep that cannot finish one gone account still does the rest of its work', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      uploadsDir = await mkdtemp(join(tmpdir(), 'uploads-erase-stuck-'));
      const accounts = new Set(['erased']);
      // The record store refuses the one step an erasure removes in (`take`), and nothing else.
      let refuseTake = false;
      const real = new MemorySharedState();
      const shared: typeof real = Object.assign(Object.create(real) as typeof real, {
        store: ((declaration: { name: string }) => {
          const store = real.store(declaration);
          return new Proxy(store, {
            get: (target, property) => {
              const value = target[property as keyof typeof target] as unknown;
              if (typeof value !== 'function') return value;
              if (property === 'take' && refuseTake) return async () => Promise.reject(new Error('store out of reach'));
              return (value as (...args: unknown[]) => unknown).bind(target);
            },
          });
        }) as typeof real.store,
      });
      const store = new AgentUploadStore({
        shared,
        locks: new MemoryKeyedLock(),
        root: uploadsDir,
        publicBaseUrl: PUBLIC_BASE,
        tokenPrefix: 'bevel-up_',
        accountExists: async (id) => accounts.has(id),
      });
      await store.issue({ id: 'erased' });
      // A file no record names, old enough for the sweep's last pass to take.
      const orphan = join(uploadsDir, 'upload-from-a-dead-process');
      await mkdir(uploadsDir, { recursive: true });
      await writeFile(orphan, 'orphan');
      const longAgo = new Date(Date.now() - 60 * 60 * 1000);
      await utimes(orphan, longAgo, longAgo);

      accounts.delete('erased');
      refuseTake = true;
      await store.sweepNow();

      // The gone account could not be finished, and the sweep went on all the same.
      expect(await readdir(uploadsDir)).toEqual([]);
    } finally {
      quiet.mockRestore();
    }
  });

  it('an erasure asks every store, and reports the first that failed', async () => {
    const asked: string[] = [];
    const slice = agentTransferErasure([
      {
        forgetUser: async () => {
          asked.push('uploads');
          throw new Error('uploads unreachable');
        },
      },
      {
        forgetUser: async () => {
          asked.push('downloads');
        },
      },
    ]);
    await expect(slice.before({ userId: 'u' })).rejects.toThrow('uploads unreachable');
    expect(asked).toEqual(['uploads', 'downloads']);
  });

  it('bytes still arriving when their account is erased are refused and removed', async () => {
    const { a, b } = await twoWorkers();
    const { token } = await a.issue({ id: 'erased' });
    const slow = (async function* (): AsyncIterable<Buffer> {
      yield Buffer.from('first half');
      // The erasure lands on another worker while the upload is still arriving.
      await b.forgetUser('erased');
      yield Buffer.from('second half');
    })();
    await expect(a.receive(token, 'payslip.pdf', slow)).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('of two applies arriving on two workers at once, one holds the token', async () => {
    const { a, b } = await twoWorkers();
    const { token } = await a.issue({ id: 'u' });
    await a.receive(token, 'a.md', bytes('x'));
    const outcomes = await Promise.allSettled([a.claim(token, 'u'), b.claim(token, 'u'), a.claim(token, 'u')]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    // Released on the worker that did not take it, it can be claimed again.
    await b.release(token);
    await expect(b.claim(token, 'u')).resolves.toMatchObject({ filename: 'a.md' });
  });

  it('a second upload against one token is refused whichever worker it reaches', async () => {
    const { a, b } = await twoWorkers();
    const { token } = await a.issue({ id: 'u' });
    const outcomes = await Promise.allSettled([a.receive(token, 'a.md', bytes('one')), b.receive(token, 'b.md', bytes('two'))]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(await readdir(uploadsDir)).toHaveLength(1);
  });

  it('counts the tokens a user holds across workers', async () => {
    const { a, b } = await twoWorkers();
    for (let i = 0; i < 5; i++) {
      await a.issue({ id: 'u' });
      await b.issue({ id: 'u' });
    }
    await expect(a.issue({ id: 'u' })).rejects.toThrow(/already hold 10/);
    await expect(b.issue({ id: 'u' })).rejects.toThrow(/already hold 10/);
    await expect(b.issue({ id: 'someone-else' })).resolves.toBeDefined();
  });

  it('a sweep on one worker leaves alone what an apply on another is holding', async () => {
    const { a, b } = await twoWorkers({ ttlMs: 50 });
    const { token } = await a.issue({ id: 'u' });
    await a.receive(token, 'a.md', bytes('held'));
    const claimed = await b.claim(token, 'u');
    await new Promise((r) => setTimeout(r, 120));
    await a.sweepNow();
    expect(await readFile(claimed.absolutePath, 'utf8')).toBe('held');
    await b.release(token);
    await a.sweepNow();
    expect(await readdir(uploadsDir)).toEqual([]);
  });
});

describe('the staging root', () => {
  it('refuses a boot that would stage uploads inside a workspace', async () => {
    const workspaces = await mkdtemp(join(tmpdir(), 'ws-root-'));
    try {
      for (const inside of [workspaces, join(workspaces, 'agent-uploads'), join(workspaces, 'a', 'b')]) {
        await expect(assertUploadsRootOutsideWorkspaces(inside, workspaces)).rejects.toThrow(
          /AGENT_UPLOADS_ROOT/,
        );
      }
      // Through a LINK, too: where the path resolves to is what decides it.
      const linked = join(workspaces, '..', `link-${basename(workspaces)}`);
      await symlink(workspaces, linked);
      try {
        await expect(assertUploadsRootOutsideWorkspaces(join(linked, 'uploads'), workspaces)).rejects.toThrow(
          /AGENT_UPLOADS_ROOT/,
        );
      } finally {
        await rm(linked, { force: true });
      }
      // A sibling — the default — is what the invariant asks for.
      await assertUploadsRootOutsideWorkspaces(join(workspaces, '..', 'agent-uploads'), workspaces);
    } finally {
      await rm(workspaces, { recursive: true, force: true });
    }
  });
});

describe('an upload is never readable through a file tool', () => {
  it('sits outside every workspace, and no path reaches it', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'secret.md', Buffer.from('held outside'));
    const [stored] = await readdir(uploadsDir);
    // Not in the workspace tree at all.
    const names = await json<{ entries: { name: string }[] }>(
      await call(base, 'list_files', { branch: DRAFT, path: KB_DIR }),
    );
    expect((names.entries ?? []).map((e) => e.name)).not.toContain(stored);
    // And no spelling of a workspace path leaves the repository to find it.
    for (const path of [`${KB_DIR}/../../agent-uploads/${stored}`, `../${stored}`, `/${stored}`]) {
      const res = await call(base, 'read_file', { branch: DRAFT, path });
      expect(res.status).not.toBe(200);
    }
  });
});

describe('the write tools name the upload route', () => {
  it('says so on write_file, write_files and edit_file', async () => {
    await start();
    const tools = await toolRegistry.listExternal();
    for (const name of ['write_file', 'write_files', 'edit_file']) {
      const def = tools.find((t) => t.name === name);
      expect(def, name).toBeDefined();
      const description = def!.description;
      expect(description, name).toContain('request_file_upload');
      expect(description, name).toContain('apply_file_upload');
      // And what goes that way, in the one sentence a description has room for.
      expect(description, name).toMatch(/large, escape-heavy or binary/i);
    }
  });

  it('says why, and how, once — in the rules every file tool shares', () => {
    // The three failures the route exists for are named where the full
    // explanation lives: said on each of three descriptions, it took every one
    // of them past the length a client cuts at.
    const rule = sharedFileRules(DEFAULT_KB_LAYOUT, '').find((r) => r.id === 'upload-route');
    expect(rule).toBeDefined();
    expect(rule!.body).toMatch(/cut off mid-answer/);
    expect(rule!.body).toMatch(/escapes fails to parse/);
    expect(rule!.body).toMatch(/an image, a PDF or a zip/);
    expect(rule!.body).toContain('`request_file_upload`');
    expect(rule!.body).toContain('`apply_file_upload`');
  });
});

describe('the token travels in the path or in a header', () => {
  /** POST bytes to the BARE address, the token in `x-upload-token`. */
  const sendWithHeader = (
    base: string,
    token: string,
    filename: string,
    data: Buffer,
    contentType = 'application/octet-stream',
  ) =>
    fetch(`${base}/api/agent/uploads?filename=${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: { 'content-type': contentType, 'x-upload-token': token },
      body: new Uint8Array(data),
    });

  it('takes the token as a header on the bare address, and the apply lands those bytes', async () => {
    const base = await start();
    const { token } = await request(base);
    const res = await sendWithHeader(base, token, 'notes.md', Buffer.from('hello'));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ filename: 'notes.md', bytes: 5, kind: 'file' });
    const answer = await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Pages` });
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Pages/notes.md`, outcome: 'created' }]);
    expect(await readFile(join(tempDir, KB_DIR, 'Pages/notes.md'), 'utf8')).toBe('hello');
  });

  it('keeps the bytes a stream on the bare address too, whatever content-type is claimed', async () => {
    const base = await start();
    const { token } = await request(base);
    // The global `express.json()` would drain this body — the header form has
    // to be exempt by the same rule the path form is, or a zip sent as
    // `application/json` reaches the handler with nothing left in it.
    const zip = zipOf({ 'a.md': 'a' });
    const res = await sendWithHeader(base, token, 'archive.zip', zip, 'application/json');
    expect(await json(res)).toEqual({ filename: 'archive.zip', bytes: zip.byteLength, kind: 'zip', entries: 1 });
  });

  it('exempts both spellings of the address from the JSON parser', () => {
    expect(isAgentUploadRawBodyPath('/api/agent/uploads')).toBe(true);
    expect(isAgentUploadRawBodyPath('/api/agent/uploads/')).toBe(true);
    expect(isAgentUploadRawBodyPath('/API/Agent/Uploads')).toBe(true);
    expect(isAgentUploadRawBodyPath('/api/agent/uploads/bevel-up_abc')).toBe(true);
    expect(isAgentUploadRawBodyPath('/api/agent/uploadsomething')).toBe(false);
    expect(isAgentUploadRawBodyPath('/api/agent/tools/write_file')).toBe(false);
  });

  it('gives the bare address with NO token the same single refusal an unknown token gets', async () => {
    const base = await start();
    const bare = await fetch(`${base}/api/agent/uploads?filename=notes.md`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from('hello'),
    });
    const unknown = await send(base, 'bevel-up_nosuchtoken', 'notes.md', Buffer.from('hello'));
    expect(bare.status).toBe(404);
    expect(unknown.status).toBe(404);
    // The same words: a caller holding no token learns nothing from the
    // difference, not even that a header would have been read.
    expect(await json(bare)).toEqual(await json(unknown));
  });

  it('lets the path win when a stale header names a different token', async () => {
    const base = await start();
    const first = await request(base);
    const second = await request(base);
    const res = await fetch(`${base}/api/agent/uploads/${encodeURIComponent(first.token)}?filename=notes.md`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-upload-token': second.token },
      body: Buffer.from('hello'),
    });
    expect(res.status).toBe(200);
    // The bytes belong to the token in the address that was POSTed to; the
    // other token is still open and still holds nothing.
    const landed = await apply(base, { branch: DRAFT, token: first.token, destination: `${KB_DIR}/Pages` });
    expect(landed.files).toEqual([{ path: `${KB_DIR}/Pages/notes.md`, outcome: 'created' }]);
    const empty = await apply(base, { branch: DRAFT, token: second.token, destination: `${KB_DIR}/Pages` });
    expect(empty.error).toBeDefined();
  });
});

describe('an apply takes the destination folder\'s turn', () => {
  it('lands its batch INSIDE the turn, over the destination it was given', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'skill.zip', zipOf({ 'SKILL.md': '# s\n', 'docs/a.md': 'a' }));
    await apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Skills/my-skill` });
    // One turn, over the destination — the same folder `delete_folder` takes
    // its turn over, which is what makes the two wait for each other.
    expect(folderTurns).toEqual([`${KB_DIR}/Skills/my-skill`]);
    // And the batch landed while that turn was held, not before or after it:
    // a turn taken around nothing would serialise nothing.
    expect(batchTurnDepth).toEqual([1]);
  });

  it('lands nothing while another caller holds a turn over that subtree', async () => {
    const base = await start();
    const { token } = await request(base);
    await send(base, token, 'page.md', Buffer.from('mine\n'));
    // The turn a concurrent `delete_folder` would be holding over the
    // destination, held open until this test lets go.
    let release!: () => void;
    folderTurnGate = new Promise<void>((resolve) => (release = resolve));
    const pending = apply(base, { branch: DRAFT, token, destination: `${KB_DIR}/Pages` });
    // Until the apply ASKS for the turn — no sleep, so a loaded runner cannot
    // turn this into a flake, and nothing here depends on how long the judging
    // took. Racing the apply itself means a regression that never asks for a
    // turn fails on the assertions below instead of hanging to the timeout.
    await Promise.race([folderTurnAsked, pending]);
    // Asked for, and not yet granted: the apply is parked on the gate, which
    // is what makes every assertion that follows a statement about waiting.
    expect(folderTurns).toEqual([`${KB_DIR}/Pages`]);
    expect(turnsHeld).toBe(0);
    expect(batches).toEqual([]);
    await expect(readFile(join(tempDir, KB_DIR, 'Pages/page.md'), 'utf8')).rejects.toThrow();
    // Now the folder is free, and the same apply finishes on it.
    release();
    const answer = await pending;
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Pages/page.md`, outcome: 'created' }]);
    expect(batches).toHaveLength(1);
    expect(await readFile(join(tempDir, KB_DIR, 'Pages/page.md'), 'utf8')).toBe('mine\n');
  });
});

describe('a read-only deployment lands no upload', () => {
  /** A host's verdict: the deployment may be read, not changed. */
  const readOnly: IWriteAccess = {
    canWrite: async () => ({ ok: false, message: 'This workspace is read-only until an admin adds seats.' }),
  };

  /**
   * Both upload tools must be WRITE tools, because the read-only gate's HTTP
   * half cannot refuse them: `/api/agent/` is on its always-writable list, on
   * the stated grounds that "every tool call is judged by the tool layer
   * itself, which knows a write tool from a read". That makes `write: true` on
   * these two mounts the only thing standing between a read-only deployment
   * and a commit — worth a test that fails if either loses the flag, rather
   * than a comment hoping nobody does.
   */
  it('refuses request_file_upload and apply_file_upload at the tool layer', async () => {
    const base = await start({ writeAccess: readOnly });
    for (const tool of ['request_file_upload', 'apply_file_upload']) {
      const res = await call(base, tool, { branch: DRAFT, token: 'bevel-up_x', destination: KB_DIR });
      expect(res.status, tool).toBe(403);
      expect(await json<{ code?: string }>(res), tool).toMatchObject({ code: READ_ONLY_CODE });
    }
  });

  /**
   * The raw upload route is NOT a tool and never reaches the tool layer, so
   * the always-writable prefix does let its bytes through. That is harmless
   * and deliberate: it stages bytes beside the workspaces root and commits
   * nothing, no new token can be issued while the deployment is read-only
   * (`request_file_upload` is refused above), and bytes nobody can apply are
   * deleted when their token expires. Asserted so the reasoning is on record
   * where the behaviour is.
   */
  it('still takes the bytes of a token issued before the deployment went read-only, and lands none of them', async () => {
    const writable = await start();
    const { token } = await request(writable);
    const readOnlyServer = await start({ store: uploads, writeAccess: readOnly });
    expect((await send(readOnlyServer, token, 'notes.md', Buffer.from('hello'))).status).toBe(200);
    const refused = await call(readOnlyServer, 'apply_file_upload', {
      branch: DRAFT,
      token,
      destination: `${KB_DIR}/Pages`,
    });
    expect(refused.status).toBe(403);
    expect(batches).toEqual([]);
    await expect(readFile(join(tempDir, KB_DIR, 'Pages/notes.md'), 'utf8')).rejects.toThrow();
  });
});
