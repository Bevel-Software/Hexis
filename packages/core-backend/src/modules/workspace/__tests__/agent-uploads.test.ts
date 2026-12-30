import type { Server as HttpServer } from 'node:http';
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
import { DEFAULT_KB_LAYOUT } from '@bevel-software/platform-shared';
import { sharedFileRules } from '../../agent-instructions/index.js';
import { JobRunner, MemorySharedState } from '../../../state-memory/index.js';
import { InProcessKeyedLock as MemoryKeyedLock } from '../../../shared/in-process-keyed-lock.js';
import { AlwaysHeldLease } from '../../../__tests__/always-held-lease.js';
import { agentTransferErasure } from '../agent-transfer-erasure.js';
import { MemoryObjectStore } from '../../../__tests__/memory-object-store.js';
import { FileStorage, UPLOAD_PART_BYTES, placeFor, storedFileOf } from '../../file-storage/index.js';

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
/** The bucket in memory of a test that set up a file storage. */
let bucket: MemoryObjectStore | undefined;
/** The id of the test space every path of a branch is in. */
const SPACE = '11111111-1111-4111-8111-111111111111';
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

interface StartOptions {
  access?: IAccessControl;
  /** The read-before-write gate the tools are handed (none by default, as in most harnesses). */
  changeGate?: IChangeReadGate;
  userId?: string;
  userEmail?: string;
  ttlMs?: number;
  /** A file storage over a bucket in memory: a file the rule places there goes to it. */
  storage?: FileStorage;
  /** How many tokens one user may hold open at once. */
  maxOpenPerUser?: number;
  /** Start the periodic sweep at this interval BEFORE any token is issued. */
  sweepEveryMs?: number;
  /** The store's listing seam, for a test that needs to hold a sweep open. */
  listRoot?: (root: string) => Promise<string[]>;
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
      storage: () => options.storage ?? null,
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
      readPlaceOf: async () => ({ repoDir: `${tempDir}/knowledge-base`, gitDir: `${tempDir}/knowledge-base`, store: null }),
      hasBootstrappedWorkspace: async () => false,
      // As `WorkspaceService` decides it, for a test space that holds every path of the branch.
      fileStorage: () => options.storage ?? null,
      bucketPlaceAt: async (_id: string, wsPath: string, size: number) =>
        options.storage && placeFor(options.storage, wsPath, size) === 'bucket' ? { storage: options.storage, spaceId: SPACE, replaces: null } : null,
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
  token: string;
  place: 'bucket' | 'space';
  partBytes: number;
  parts: number;
  uploadUrl: string;
  expiresAt: string;
  expiresInSeconds: number;
  note?: string;
}

/** `request_file_upload`, answered whole: the issued upload, or the refusal's body and status. */
const requestUpload = async (base: string, body: Record<string, unknown>): Promise<{ status: number; body: Issued & { error?: string; code?: string; kind?: string } }> => {
  const res = await call(base, 'request_file_upload', body);
  return { status: res.status, body: await json(res) };
};

/** The upload address of `issued` on this test's server (the server names its public base, which no test serves). */
const onServer = (base: string, url: string): string => `${base}${new URL(url).pathname}`;

/** A page of part addresses, read with the token in the header, as the app's client reads it. */
const partsPage = async (base: string, issued: Issued, from = 1, count = 1000): Promise<{ status: number; body: { parts: { part: number; bytes: number; url: string }[]; next?: number; error?: string } }> => {
  const address = onServer(base, issued.uploadUrl).replace(/\/[^/]*$/, '');
  const res = await fetch(`${address}?from=${from}&count=${count}`, { headers: { 'x-upload-token': issued.token } });
  return { status: res.status, body: await json(res) };
};

/** `PUT` one part to its address: Hexis's on this server, or the memory bucket's. */
const putPart = async (base: string, url: string, bytes: Buffer): Promise<number> => {
  if (url.startsWith('memory://')) return bucket!.sendPart(url, bytes);
  return (await fetch(onServer(base, url), { method: 'PUT', body: new Uint8Array(bytes) })).status;
};

/** Send every part of `data` for `issued`, in the order `order` gives (default: in order). */
const sendParts = async (base: string, issued: Issued, data: Buffer, order?: number[]): Promise<void> => {
  const { body } = await partsPage(base, issued);
  for (const n of order ?? body.parts.map((p) => p.part)) {
    const part = body.parts.find((p) => p.part === n)!;
    const status = await putPart(base, part.url, data.subarray((n - 1) * issued.partBytes, (n - 1) * issued.partBytes + part.bytes));
    if (status !== 200) throw new Error(`part ${n} answered ${status}`);
  }
};

interface ApplyAnswer {
  path: string;
  destination: string;
  count: number;
  total: number;
  files: { path: string; outcome: string; error?: string; message?: string }[];
  truncated?: boolean;
  error?: string;
  code?: string;
  kind?: string;
  proposal?: { targetBranch: string; draftBranch: string; steps: { tool: string }[] };
  canPropose?: boolean;
}

const apply = async (base: string, body: Record<string, unknown>): Promise<ApplyAnswer> => json<ApplyAnswer>(await call(base, 'apply_file_upload', body));

/**
 * The three steps, as every client takes them: `request_file_upload` for
 * `destination/filename`, every part sent, `apply_file_upload`. A refusal
 * of the request is answered as the apply's would be, its body as it came.
 */
const land = async (
  base: string,
  options: { branch: string; destination: string; filename: string; data: Buffer; mode?: string; all?: boolean },
): Promise<ApplyAnswer> => {
  const { branch, destination, filename, data, mode, all } = options;
  const requested = await requestUpload(base, { branch, path: `${destination}/${filename}`, size: data.byteLength, ...(mode ? { mode } : {}) });
  if (requested.status !== 200) return requested.body as unknown as ApplyAnswer;
  await sendParts(base, requested.body, data);
  const answer = await apply(base, { token: requested.body.token, ...(all ? { all } : {}) });
  return answer.path === undefined ? answer : { ...answer, destination: answer.path.slice(0, answer.path.lastIndexOf('/')) };
};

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

/** A store over a memory bucket, for a test of uploads kept in the bucket. */
const withBucket = (minBytes = 10 * 1024 * 1024, maxBytes = 4096 * 1024 * 1024): FileStorage => {
  bucket = new MemoryObjectStore(true);
  return new FileStorage(bucket, minBytes, maxBytes);
};

describe('request_file_upload', () => {
  it('answers a 7 GB request with its part count and an upload address, not the parts', async () => {
    const base = await start({ storage: withBucket(10 * 1024 * 1024, 8192 * 1024 * 1024) });
    const size = 7 * 1024 ** 3;
    const { status, body } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Masters/cover.psd`, size });
    expect(status).toBe(200);
    expect(body).toMatchObject({ place: 'bucket', partBytes: UPLOAD_PART_BYTES, parts: 448, expiresInSeconds: 12 * 60 * 60 });
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'expiresInSeconds', 'partBytes', 'parts', 'place', 'token', 'uploadUrl']);
    expect(JSON.stringify(body)).not.toContain('memory://');
    expect(body.uploadUrl).toBe(`${PUBLIC_BASE}/api/agent/uploads/${encodeURIComponent(body.token)}`);
    expect(Date.parse(body.expiresAt) - Date.now()).toBeGreaterThan(11.9 * 60 * 60 * 1000);
    // The bucket's upload is open, and nothing is at the key yet.
    expect(bucket!.uploads.size).toBe(1);
    expect(bucket!.keys()).toEqual([]);
  });

  it('answers 192 parts of 16 MB for a 3 GB .psd, read a page at a time', async () => {
    const base = await start({ storage: withBucket() });
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Masters/cover.psd`, size: 3_221_225_472 });
    expect(issued).toMatchObject({ place: 'bucket', parts: 192, partBytes: 16 * 1024 * 1024 });
    const first = await partsPage(base, issued, 1, 100);
    expect(first.body.parts).toHaveLength(100);
    expect(first.body.next).toBe(101);
    const last = await partsPage(base, issued, 101, 100);
    expect(last.body.parts.map((p) => p.part)).toEqual(Array.from({ length: 92 }, (_, i) => 101 + i));
    expect(last.body.next).toBeUndefined();
    expect(last.body.parts.every((p) => p.bytes === UPLOAD_PART_BYTES)).toBe(true);
    expect(last.body.parts.every((p) => p.url.startsWith('memory://'))).toBe(true);
  });

  it('keeps text below the limit in the space, and with no file storage everything', async () => {
    const withStorage = await start({ storage: withBucket(1000) });
    expect((await requestUpload(withStorage, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 999 })).body.place).toBe('space');
    expect((await requestUpload(withStorage, { branch: DRAFT, path: `${KB_DIR}/a.json`, size: 1000 })).body.place).toBe('bucket');
    expect((await requestUpload(withStorage, { branch: DRAFT, path: `${KB_DIR}/a.png`, size: 200 * 1024 })).body.place).toBe('bucket');
    const without = await start();
    expect((await requestUpload(without, { branch: DRAFT, path: `${KB_DIR}/a.png`, size: 200 * 1024 })).body.place).toBe('space');
  });

  it('unpacks a .zip up to "Largest file", and keeps a larger one that fits the bucket as one file, saying so', async () => {
    const MB = 1024 * 1024;
    // "Largest file" at its default: a .zip above it fits nowhere.
    const base = await start({ storage: withBucket(10 * MB, 100 * MB) });
    const unpacked = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/drop.zip`, size: 100 * MB });
    expect(unpacked.body).toMatchObject({ place: 'space', parts: 7 });
    expect(unpacked.body.note).toBeUndefined();
    const over = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/drop.zip`, size: 100 * MB + 1 });
    expect(over.status).toBe(413);
    expect(over.body.error).toContain('100 MB');
    expect(over.body.token).toBeUndefined();
    // "Largest file" above what Hexis holds in memory: a .zip between the two is a file of the bucket.
    const large = await start({ storage: withBucket(10 * MB, 4096 * MB) });
    const kept = await requestUpload(large, { branch: DRAFT, path: `${KB_DIR}/drop.zip`, size: 2048 * MB + 1 });
    expect(kept.body).toMatchObject({ place: 'bucket', parts: 129 });
    expect(kept.body.note).toContain('larger than 2,048 MB');
    expect(kept.body.note).toContain('not unpacked');
    // One the caller asked to keep as a file is what was asked: nothing to say.
    const asked = await requestUpload(large, { branch: DRAFT, path: `${KB_DIR}/drop.zip`, size: 2048 * MB + 1, unzip: false });
    expect(asked.body.place).toBe('bucket');
    expect(asked.body.note).toBeUndefined();
  });

  it('refuses a size above the limit of where the file is kept, naming the limit, and gives no address', async () => {
    const without = await start();
    const noStorage = await requestUpload(without, { branch: DRAFT, path: `${KB_DIR}/big.png`, size: 60 * 1024 * 1024 });
    expect(noStorage.status).toBe(413);
    expect(noStorage.body.error).toContain('50 MB');
    expect(noStorage.body.token).toBeUndefined();
    const withStorage = await start({ storage: withBucket(10 * 1024 * 1024, 4096 * 1024 * 1024) });
    const large = await requestUpload(withStorage, { branch: DRAFT, path: `${KB_DIR}/big.psd`, size: 4096 * 1024 * 1024 + 1 });
    expect(large.status).toBe(413);
    expect(large.body.error).toContain('4,096 MB');
    expect(bucket!.uploads.size).toBe(0);
  });

  it('refuses `create` on a path that exists, and a caller without write access, before any address', async () => {
    const base = await start({ storage: withBucket() });
    await mkdir(join(tempDir, KB_DIR, 'Pages'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Pages/there.png'), PNG);
    const exists = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Pages/there.png`, size: 10 });
    expect(exists.status).toBe(409);
    expect(exists.body.token).toBeUndefined();
    const denied = await start({ access: denyWritesAtHead(() => true), storage: withBucket() });
    const refused = await requestUpload(denied, { branch: PROTECTED, path: `${KB_DIR}/Pages/new.png`, size: 10 });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ kind: 'write-denied' });
    expect(refused.body.token).toBeUndefined();
    expect(bucket!.uploads.size).toBe(0);
  });

  it('refuses a path that is a folder, before any address', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR, 'Pages/Box'), { recursive: true });
    const res = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Pages/Box`, size: 1, mode: 'overwrite' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'is_a_folder' });
  });

  it('refuses a size that is not a whole number of bytes from 0', async () => {
    const base = await start();
    for (const size of [-1, 1.5, '10']) {
      expect((await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size })).status).toBe(400);
    }
  });

  it('refuses another token once one user holds the most they may, and gives one back when it is applied', async () => {
    const base = await start({ maxOpenPerUser: 2 });
    const one = (await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 1 })).body;
    await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/b.md`, size: 1 });
    const third = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/c.md`, size: 1 });
    expect(third.status).toBe(429);
    await sendParts(base, one, Buffer.from('a'));
    expect((await apply(base, { token: one.token })).count).toBe(1);
    expect((await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/c.md`, size: 1 })).status).toBe(200);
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

describe('the part addresses', () => {
  it('takes each part sent to Hexis at its exact length, and refuses another length', async () => {
    const base = await start();
    const data = Buffer.from('twelve bytes');
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: data.byteLength });
    const { body } = await partsPage(base, issued);
    expect(body.parts).toEqual([{ part: 1, bytes: 12, url: `${PUBLIC_BASE}/api/agent/uploads/${encodeURIComponent(issued.token)}/parts/1` }]);
    expect(await putPart(base, body.parts[0]!.url, Buffer.from('too long, by far'))).toBe(413);
    expect(await putPart(base, body.parts[0]!.url, Buffer.from('short'))).toBe(400);
    expect(await putPart(base, body.parts[0]!.url, data)).toBe(200);
    // Stored outside every workspace.
    expect(await readdir(uploadsDir)).toHaveLength(1);
    expect(await readdir(join(tempDir, KB_DIR)).catch(() => [])).toEqual([]);
  });

  it('needs no session of any kind: the token is the whole credential, in the path or a header', async () => {
    const base = await start();
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 1 });
    const inPath = await fetch(onServer(base, issued.uploadUrl));
    expect(inPath.status).toBe(200);
    expect((await partsPage(base, issued)).status).toBe(200);
  });

  it('refuses an unknown token, a missing one and one of a part, with one message that says nothing about it', async () => {
    const base = await start();
    for (const res of [
      await fetch(`${base}/api/agent/uploads/bevel-up_invented`),
      await fetch(`${base}/api/agent/uploads`),
      // A page's parameters are judged after the token: a bad one tells a caller with no token nothing.
      await fetch(`${base}/api/agent/uploads?from=0&count=abc`),
      await fetch(`${base}/api/agent/uploads/bevel-up_invented?from=-1`),
      await fetch(`${base}/api/agent/uploads/bevel-up_invented/parts/1`, { method: 'PUT', body: 'x' }),
    ]) {
      expect(res.status).toBe(404);
      expect((await json<{ error: string }>(res)).error).toBe(UPLOAD_TOKEN_REFUSAL);
    }
  });

  it('keeps a part a stream whatever content-type is claimed', async () => {
    const base = await start();
    const data = Buffer.from('{"a":1}');
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.json`, size: data.byteLength });
    const { body } = await partsPage(base, issued);
    const res = await fetch(onServer(base, body.parts[0]!.url), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: data });
    expect(res.status).toBe(200);
    expect((await apply(base, { token: issued.token })).count).toBe(1);
    expect(await readFile(join(tempDir, KB_DIR, 'a.json'), 'utf8')).toBe('{"a":1}');
  });

  it('exempts every spelling of the address from the JSON parser', () => {
    expect(isAgentUploadRawBodyPath('/api/agent/uploads')).toBe(true);
    expect(isAgentUploadRawBodyPath('/api/agent/uploads/')).toBe(true);
    expect(isAgentUploadRawBodyPath('/api/Agent/Uploads/x/parts/1')).toBe(true);
    expect(isAgentUploadRawBodyPath('/api/agent/uploadsX')).toBe(false);
  });

  it('discards a token on request, with what was sent, the token in a header', async () => {
    const base = await start();
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 1 });
    await sendParts(base, issued, Buffer.from('a'));
    expect(await readdir(uploadsDir)).toHaveLength(1);
    const res = await fetch(`${base}/api/agent/uploads`, { method: 'DELETE', headers: { 'x-upload-token': issued.token } });
    expect(res.status).toBe(204);
    expect(await readdir(uploadsDir)).toEqual([]);
    expect((await call(base, 'apply_file_upload', { token: issued.token })).status).toBe(404);
  });
});

describe('an upload kept in the bucket', () => {
  it('joins parts sent out of order, and one twice, into the file that was sent, and names it by its address', async () => {
    const base = await start({ storage: withBucket() });
    const data = Buffer.concat([Buffer.from('8BPS'), Buffer.alloc(UPLOAD_PART_BYTES * 2, 3)]);
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Masters/cover.psd`, size: data.byteLength });
    expect(issued).toMatchObject({ place: 'bucket', parts: 3 });
    await sendParts(base, issued, data, [3, 1, 2, 1]);
    const answer = await apply(base, { token: issued.token });
    expect(answer).toMatchObject({ path: `${KB_DIR}/Masters/cover.psd`, count: 1, files: [{ path: `${KB_DIR}/Masters/cover.psd`, outcome: 'created' }] });
    const line = await readFile(join(tempDir, KB_DIR, 'Masters/cover.psd'), 'utf8');
    const stored = storedFileOf(line)!;
    expect(stored).toMatchObject({ size: data.byteLength, sha256: null });
    expect(stored.key.startsWith(`${SPACE}/`)).toBe(true);
    expect((await bucket!.get(stored.key, stored.version))!.equals(data)).toBe(true);
    expect(bucket!.uploads.size).toBe(0);
  });

  it('refuses HTML named .png and removes it from the bucket', async () => {
    const base = await start({ storage: withBucket() });
    const html = Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>');
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Images/logo.png`, size: html.byteLength });
    await sendParts(base, issued, html);
    const answer = await apply(base, { token: issued.token });
    expect(answer).toMatchObject({ count: 0, files: [{ path: `${KB_DIR}/Images/logo.png`, outcome: 'refused', error: 'not_its_kind' }] });
    expect(bucket!.keys().flatMap((key) => bucket!.objects.get(key) ?? [])).toEqual([]);
    await expect(readFile(join(tempDir, KB_DIR, 'Images/logo.png'))).rejects.toThrow();
  });

  it('signs a part link for one hour, and never past the end of the token', async () => {
    const secondsOf = (url: string): number => Number(/seconds=(\d+)/.exec(url)![1]);
    const base = await start({ storage: withBucket() });
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.png`, size: PNG.byteLength });
    expect(issued.expiresInSeconds).toBe(12 * 60 * 60);
    expect(secondsOf((await partsPage(base, issued)).body.parts[0]!.url)).toBe(60 * 60);
    const ending = await start({ storage: withBucket(), ttlMs: 10 * 60 * 1000 });
    const { body: short } = await requestUpload(ending, { branch: DRAFT, path: `${KB_DIR}/a.png`, size: PNG.byteLength });
    const left = secondsOf((await partsPage(ending, short)).body.parts[0]!.url);
    expect(left).toBeGreaterThan(9 * 60);
    expect(left).toBeLessThanOrEqual(10 * 60);
  });

  it('signs each link of a page for what is left as it is signed, and none in the last second of the token', async () => {
    const base = await start({ storage: withBucket(), ttlMs: 10 * 60 * 1000 });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.psd`, size: UPLOAD_PART_BYTES * 2 });
      const end = Date.parse(issued.expiresAt);
      // Signing a page takes time: a minute for each link here.
      const signed: number[] = [];
      const sign = bucket!.partLink.bind(bucket!);
      bucket!.partLink = async (key, uploadId, part, bytes, seconds) => {
        signed.push(Date.now() + seconds * 1000);
        vi.setSystemTime(Date.now() + 60 * 1000);
        return sign(key, uploadId, part, bytes, seconds);
      };
      expect((await partsPage(base, issued)).body.parts).toHaveLength(2);
      expect(signed).toEqual([end, end]);
      vi.setSystemTime(end - 999);
      expect(await partsPage(base, issued)).toMatchObject({ status: 404, body: { error: UPLOAD_TOKEN_REFUSAL } });
      expect(signed).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives a token the parts of its own upload only, lands it at the path it was asked for, and dies with the apply', async () => {
    const base = await start({ storage: withBucket() });
    const { body: mine } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/mine.png`, size: PNG.byteLength });
    const { body: other } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/other.png`, size: PNG.byteLength + 1 });
    const [mineId, otherId] = [...bucket!.uploads.keys()];
    // The upload's id and the declared length are in each address, and neither is the caller's to choose.
    expect((await partsPage(base, mine)).body.parts.map((p) => p.url)).toEqual([expect.stringContaining(`memory://${mineId}/1?bytes=${PNG.byteLength}&`)]);
    expect((await partsPage(base, other)).body.parts.map((p) => p.url)).toEqual([expect.stringContaining(`memory://${otherId}/1?bytes=${PNG.byteLength + 1}&`)]);
    await sendParts(base, mine, PNG);
    // A path named with the token is refused: the path is the one the token was issued for.
    expect((await call(base, 'apply_file_upload', { token: mine.token, path: `${KB_DIR}/elsewhere.png` })).status).toBe(400);
    expect((await apply(base, { token: mine.token })).files).toEqual([{ path: `${KB_DIR}/mine.png`, outcome: 'created' }]);
    expect(await partsPage(base, mine)).toMatchObject({ status: 404, body: { error: UPLOAD_TOKEN_REFUSAL } });
    expect((await call(base, 'apply_file_upload', { token: mine.token })).status).toBe(404);
    // The other upload is untouched.
    expect((await partsPage(base, other)).status).toBe(200);
  });

  it('removes the finished file when its first bytes cannot be read, and answers the failure', async () => {
    const base = await start({ storage: withBucket() });
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.png`, size: PNG.byteLength });
    await sendParts(base, issued, PNG);
    bucket!.get = async () => {
      throw new Error('the bucket hung up');
    };
    expect((await call(base, 'apply_file_upload', { token: issued.token })).status).toBe(500);
    expect(bucket!.keys().flatMap((key) => bucket!.objects.get(key) ?? [])).toEqual([]);
    await expect(readFile(join(tempDir, KB_DIR, 'a.png'))).rejects.toThrow();
  });

  it('refuses an upload a part of which never arrived as incomplete, and leaves nothing in the bucket', async () => {
    const base = await start({ storage: withBucket() });
    const data = Buffer.alloc(UPLOAD_PART_BYTES + 10, 1);
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.bin`, size: data.byteLength });
    const { body } = await partsPage(base, issued);
    // Part 1 longer than its address was signed for: the bucket refuses it.
    expect(await putPart(base, body.parts[0]!.url, Buffer.alloc(UPLOAD_PART_BYTES + 1))).toBe(403);
    expect(await putPart(base, body.parts[1]!.url, data.subarray(UPLOAD_PART_BYTES))).toBe(200);
    const res = await call(base, 'apply_file_upload', { token: issued.token });
    expect(res.status).toBe(400);
    expect(await json<{ kind?: string }>(res)).toMatchObject({ kind: 'stored-file-incomplete' });
    expect(bucket!.uploads.size).toBe(0);
    expect(bucket!.keys()).toEqual([]);
  });

  it('removes the finished file when the path refuses it under the lock', async () => {
    const base = await start({ storage: withBucket() });
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Images/logo.png`, size: PNG.byteLength });
    await sendParts(base, issued, PNG);
    // Somebody made the file meanwhile: `create` refuses it under the lock.
    await mkdir(join(tempDir, KB_DIR, 'Images'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Images/logo.png'), 'theirs');
    const answer = await apply(base, { token: issued.token });
    expect(answer.files).toEqual([expect.objectContaining({ outcome: 'refused', error: 'exists' })]);
    expect(bucket!.keys().flatMap((key) => bucket!.objects.get(key) ?? [])).toEqual([]);
    expect(await readFile(join(tempDir, KB_DIR, 'Images/logo.png'), 'utf8')).toBe('theirs');
  });

  it('aborts the bucket upload and deletes the parts when nobody applies it in time', async () => {
    const base = await start({ storage: withBucket(), ttlMs: 300 });
    const { body: inBucket } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.png`, size: PNG.byteLength });
    const { body: inSpace } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 1 });
    await sendParts(base, inSpace, Buffer.from('a'));
    expect(bucket!.uploads.size).toBe(1);
    expect(await readdir(uploadsDir)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 400));
    await uploads.sweepNow();
    expect(bucket!.uploads.size).toBe(0);
    expect(await readdir(uploadsDir)).toEqual([]);
    for (const token of [inBucket.token, inSpace.token]) expect((await call(base, 'apply_file_upload', { token })).status).toBe(404);
  });
});

describe('an upload kept in the space', () => {
  it('lands an empty file, and keeps it in the space whatever its name, also with a file storage', async () => {
    const base = await start({ storage: withBucket() });
    for (const name of ['Notes/empty.md', 'Images/.gitkeep', 'Data/empty.bin']) {
      const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/${name}`, size: 0 });
      expect(issued).toMatchObject({ place: 'space', parts: 1 });
      await sendParts(base, issued, Buffer.alloc(0));
      expect((await apply(base, { token: issued.token })).files).toEqual([{ path: `${KB_DIR}/${name}`, outcome: 'created' }]);
      expect((await readFile(join(tempDir, KB_DIR, name))).byteLength).toBe(0);
    }
    expect(bucket!.uploads.size).toBe(0);
    expect(bucket!.keys()).toEqual([]);
  });

  it('joins parts sent to Hexis and writes the file to git', async () => {
    const base = await start();
    const data = Buffer.concat([PNG, Buffer.alloc(UPLOAD_PART_BYTES, 9)]);
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Images/big.png`, size: data.byteLength });
    expect(issued).toMatchObject({ place: 'space', parts: 2 });
    await sendParts(base, issued, data, [2, 1]);
    expect((await apply(base, { token: issued.token })).files).toEqual([{ path: `${KB_DIR}/Images/big.png`, outcome: 'created' }]);
    expect((await readFile(join(tempDir, KB_DIR, 'Images/big.png'))).equals(data)).toBe(true);
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('keeps a .zip as a file with `unzip: false`, and lands its entries without it', async () => {
    const base = await start();
    const zip = zipOf({ 'a.md': 'a' });
    const { body: kept } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Drop/bundle.zip`, size: zip.byteLength, unzip: false });
    await sendParts(base, kept, zip);
    expect((await apply(base, { token: kept.token })).files).toEqual([{ path: `${KB_DIR}/Drop/bundle.zip`, outcome: 'created' }]);
    expect((await readFile(join(tempDir, KB_DIR, 'Drop/bundle.zip'))).equals(zip)).toBe(true);
    const unpacked = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, filename: 'bundle.zip', data: zip });
    expect(unpacked.files).toEqual([{ path: `${KB_DIR}/Drop/a.md`, outcome: 'created' }]);
  });

  it('checks the first bytes of a file kept in the space, and of each entry of a .zip', async () => {
    const base = await start();
    const html = Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>');
    const single = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Images`, filename: 'logo.png', data: html });
    expect(single).toMatchObject({ count: 0, files: [{ path: `${KB_DIR}/Images/logo.png`, outcome: 'refused', error: 'not_its_kind' }] });
    expect(single.files[0]!.message).toContain('.png');
    const zip = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Images`, filename: 'all.zip', data: zipOf({ 'fake.png': html, 'real.png': PNG, 'page.html': html }) });
    expect(outcomeAt(zip, `${KB_DIR}/Images/fake.png`)).toMatchObject({ outcome: 'refused', error: 'not_its_kind' });
    expect(outcomeAt(zip, `${KB_DIR}/Images/real.png`)).toMatchObject({ outcome: 'created' });
    expect(outcomeAt(zip, `${KB_DIR}/Images/page.html`)).toMatchObject({ outcome: 'created' });
    expect((await readdir(join(tempDir, KB_DIR, 'Images'))).sort()).toEqual(['page.html', 'real.png']);
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('refuses an apply while a part is missing, and lands once it is sent', async () => {
    const base = await start();
    const data = Buffer.alloc(UPLOAD_PART_BYTES + 5, 2);
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.bin`, size: data.byteLength });
    const { body } = await partsPage(base, issued);
    expect(await putPart(base, body.parts[0]!.url, data.subarray(0, UPLOAD_PART_BYTES))).toBe(200);
    const early = await call(base, 'apply_file_upload', { token: issued.token });
    expect(early.status).toBe(400);
    expect((await json<{ error: string }>(early)).error).toContain('incomplete');
    expect(await putPart(base, body.parts[1]!.url, data.subarray(UPLOAD_PART_BYTES))).toBe(200);
    expect((await apply(base, { token: issued.token })).count).toBe(1);
  });
});

describe('apply_file_upload', () => {
  it('lands a zip\'s entries in ONE commit, each created, keeping the folder structure', async () => {
    const base = await start();
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Skills/my-skill`, filename: 'skill.zip', data: zipOf({
      'SKILL.md': '# My skill\n',
      'references/guide.md': 'guide\n',
      'assets/logo.png': PNG,
    }) });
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
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Pages`, filename: 'page.html', data: Buffer.from('<p>hi</p>') });
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Pages/page.html`, outcome: 'created' }]);
    expect(await readFile(join(tempDir, KB_DIR, 'Pages/page.html'), 'utf8')).toBe('<p>hi</p>');
  });

  // Scenario: the zip holds SKILL.md and SKILL.md already exists, `mode` left out.
  it('refuses an existing path with `exists` under the default mode, and lands the others', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR, 'Skills/my-skill'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Skills/my-skill/SKILL.md'), 'mine\n');
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Skills/my-skill`, filename: 'skill.zip', data: zipOf({ 'SKILL.md': '# new\n', 'extra.md': 'extra\n' }) });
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
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Skills/my-skill`, mode: 'overwrite', filename: 'skill.zip', data: zipOf({ 'SKILL.md': '# new\n' }) });
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Skills/my-skill/SKILL.md`, outcome: 'replaced' }]);
    expect(await readFile(join(tempDir, KB_DIR, 'Skills/my-skill/SKILL.md'), 'utf8')).toBe('# new\n');
  });

  it('`mode: update` refuses a path that does not exist and updates one that does', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR, 'Pages'), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'Pages/there.md'), 'old\n');
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Pages`, filename: 'pair.zip', data: zipOf({ 'there.md': 'new\n', 'missing.md': 'nope\n' }), mode: 'update' });
    expect(outcomeAt(answer, `${KB_DIR}/Pages/there.md`)).toMatchObject({ outcome: 'updated' });
    expect(outcomeAt(answer, `${KB_DIR}/Pages/missing.md`)).toMatchObject({
      outcome: 'refused',
      error: 'missing',
    });
    expect(await readFile(join(tempDir, KB_DIR, 'Pages/there.md'), 'utf8')).toBe('new\n');
  });

  it('refuses a mode that is not one of the three', async () => {
    const base = await start();
    const res = await call(base, 'request_file_upload', { branch: DRAFT, path: `${KB_DIR}/Pages/a.md`, size: 1, mode: 'replace' });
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
    await land(base, { branch: DRAFT, destination: `${KB_DIR}/Pages`, filename: 'page.html', data: page });
    const landed = await readFile(join(tempDir, KB_DIR, 'Pages/page.html'));
    expect(sha(landed)).toBe(before);
  });

  it('lands a PNG byte for byte', async () => {
    const base = await start();
    const before = sha(PNG);
    await land(base, { branch: DRAFT, destination: `${KB_DIR}/Pages/assets`, filename: 'logo.png', data: PNG });
    const landed = await readFile(join(tempDir, KB_DIR, 'Pages/assets/logo.png'));
    expect(sha(landed)).toBe(before);
    expect(landed.equals(PNG)).toBe(true);
  });

  it('lands a PNG and a text file out of one zip, both with their own checksums', async () => {
    const base = await start();
    const markdown = Buffer.from('Backslashes \\\\ and "quotes" and \\u00e9 as text.\n', 'utf8');
    await land(base, { branch: DRAFT, destination: `${KB_DIR}/Mixed`, filename: 'mixed.zip', data: zipOf({ 'logo.png': PNG, 'notes.md': markdown }) });
    expect(sha(await readFile(join(tempDir, KB_DIR, 'Mixed/logo.png')))).toBe(sha(PNG));
    expect(sha(await readFile(join(tempDir, KB_DIR, 'Mixed/notes.md')))).toBe(sha(markdown));
  });

  // Scenario: the destination is on a protected branch the caller may not
  // write directly.
  it('lands nothing on a protected branch it may not write, and names the change-request route', async () => {
    const base = await start({ access: denyWritesAtHead(() => true) });
    const res = await call(base, 'request_file_upload', { branch: PROTECTED, path: `${KB_DIR}/Skills/my-skill/skill.zip`, size: 10 });
    expect(res.status).toBe(403);
    const body = await json<ApplyAnswer & { kind?: string }>(res);
    expect(body.kind).toBe('write-denied');
    expect(body.canPropose).toBe(true);
    expect(body.proposal?.steps.map((s) => s.tool)).toEqual(['create_branch', 'request_file_upload', 'open_change_request']);
    expect(batches).toEqual([]);
    // No address was given, so nothing was sent; a draft takes the same upload.
    const retry = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Skills/my-skill`, filename: 'skill.zip', data: zipOf({ 'a.md': 'a', 'b.md': 'b' }) });
    expect(retry.count).toBe(2);
  });

  it('refuses a destination the caller may not read for the read, without naming who may write it', async () => {
    const changeGate: IChangeReadGate = {
      judge: async (_ws, _email, wsPath) => ({ allowed: false, unreadable: toKbRelative(wsPath, KB_DIR) ?? wsPath }),
      assertMayChange: async () => undefined,
    };
    const base = await start({ access: denyWritesAtHead(() => true), changeGate });
    const res = await call(base, 'request_file_upload', { branch: PROTECTED, path: `${KB_DIR}/Sealed/skill.zip`, size: 10 });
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
    const answer = await land(base, { branch: PROTECTED, destination: KB_DIR, filename: 'drop.zip', data: zipOf({ 'open.md': 'open', 'Locked/secret.md': 'secret' }) });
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
    const answer = await land(base, { branch: PROTECTED, destination: KB_DIR, filename: 'drop.zip', data: zipOf({ 'open.md': 'open', 'Locked/secret.md': 'mine' }) });
    expect(outcomeAt(answer, `${KB_DIR}/Locked/secret.md`)).toMatchObject({ outcome: 'refused', error: 'write-denied' });
    expect(outcomeAt(answer, `${KB_DIR}/open.md`)).toMatchObject({ outcome: 'created' });
    expect(await readFile(join(tempDir, KB_DIR, 'Locked/secret.md'), 'utf8')).toBe('theirs\n');
  });

  // Scenario: a zip that carries a folder's ignore rules beside its files.
  it('lands a .bevelignore in the same batch as the files beside it', async () => {
    const base = await start();
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'team.zip', data: zipOf({
      'Team/.bevelignore': 'drafts/\n',
      'Team/page.md': 'page',
    }) });
    expect(answer.files.map((f) => f.outcome)).toEqual(['created', 'created']);
    expect(batches).toHaveLength(1);
    expect([...batches[0]].sort()).toEqual([`${KB_DIR}/Team/.bevelignore`, `${KB_DIR}/Team/page.md`]);
    expect(await readFile(join(tempDir, KB_DIR, 'Team/.bevelignore'), 'utf8')).toBe('drafts/\n');
  });

  // Scenario: a zip that carries a file of a name the roles and groups once had at the root.
  // Roles and groups are not files: it lands like any other file.
  it.each(['roles.yaml', 'groups.yaml', 'synced-groups.yaml'])('lands %s at the root like any other file', async (name) => {
    const base = await start();
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'drop.zip', data: zipOf({ 'ok.md': 'ok', [name]: 'roles: {}\n' }) });
    expect(outcomeAt(answer, `${KB_DIR}/${name}`)).toMatchObject({ outcome: 'created' });
    expect(answer.count).toBe(2);
    expect(await readFile(join(tempDir, KB_DIR, name), 'utf8')).toBe('roles: {}\n');
  });

  it('lands a plugin manifest like any other file', async () => {
    const base = await start();
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Plugins/team`, filename: 'plugin.zip', data: zipOf({ 'plugin.json': '{"name":"team"}\n', 'README.md': 'readme' }) });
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
    const answer = await land(base, { branch, destination: KB_DIR, mode: 'overwrite', filename: 'drop.zip', data: zipOf({ 'Team/access.md': '---\nread:\n  - everyone\n---\n', 'Team/page.md': 'page' }) });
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
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Team`, filename: 'access.md', data: Buffer.from('---\nread:\n  - everyone\n---\n') });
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
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'drop.zip', data: zipOf({ 'open.md': 'open', 'Sealed/peek.md': 'peek' }) });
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
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'drop.zip', data: zipOf({ 'open.md': 'open', 'Sealed/peek.md': 'mine' }) });
    expect(outcomeAt(answer, `${KB_DIR}/Sealed/peek.md`)).toMatchObject({ outcome: 'refused', error: 'write-denied' });
    expect(outcomeAt(answer, `${KB_DIR}/open.md`)).toMatchObject({ outcome: 'created' });
    expect(answer.count).toBe(1);
    expect(await readFile(join(tempDir, KB_DIR, 'Sealed/peek.md'), 'utf8')).toBe('theirs\n');
  });

  it('refuses an access.md in a folder the caller cannot read with the same sentence as anywhere, and lands the others', async () => {
    const sealed = { ...allowAll, canRead: async (_w: string, _u: string, rel: string) => !rel.startsWith('Sealed/') } as unknown as IAccessControl;
    const base = await start({ access: sealed });
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'drop.zip', data: zipOf({ 'open.md': 'open', 'Sealed/access.md': '---\nread:\n  - everyone\n---\n' }) });
    // It says nothing about the folder they cannot read.
    expect(outcomeAt(answer, `${KB_DIR}/Sealed/access.md`)).toMatchObject({ outcome: 'refused', message: ACCESS_FILE_SENTENCE });
    expect(outcomeAt(answer, `${KB_DIR}/open.md`)).toMatchObject({ outcome: 'created' });
    expect(batches).toEqual([[`${KB_DIR}/open.md`]]);
  });

  it('refuses an entry that would create the checkout folder\'s own name at the root', async () => {
    const base = await start();
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'drop.zip', data: zipOf({ [`${KB_DIR}/inner.md`]: 'inner', 'ok.md': 'ok' }) });
    expect(outcomeAt(answer, `${KB_DIR}/${KB_DIR}/inner.md`)).toMatchObject({
      outcome: 'refused',
      error: 'reserved-root-name',
    });
    expect(outcomeAt(answer, `${KB_DIR}/ok.md`)).toMatchObject({ outcome: 'created' });
  });

  // Scenario: a zip entry is `../outside.md` or a symbolic link.
  it('refuses an entry that would land outside the destination, and lands the others', async () => {
    const base = await start();
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, filename: 'drop.zip', data: zipWithRawNames({
      '../outside.md': 'escaped',
      '/rooted.md': 'rooted',
      'inside.md': 'inside',
    }) });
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
    const zip = new AdmZip();
    zip.addFile('link.md', Buffer.from('../../etc/passwd'));
    // The unix mode a zip records for a symbolic link (`S_IFLNK | 0777`), in
    // the high half of the external attributes.
    const entry = zip.getEntry('link.md');
    if (entry) entry.header.attr = ((0o120000 | 0o777) << 16) >>> 0;
    zip.addFile('real.md', Buffer.from('real'));
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, filename: 'links.zip', data: zip.toBuffer() });
    expect(outcomeAt(answer, 'link.md')).toMatchObject({ outcome: 'refused', error: 'link' });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/real.md`)).toMatchObject({ outcome: 'created' });
    expect(await readdir(join(tempDir, KB_DIR, 'Drop'))).toEqual(['real.md']);
  });

  it('refuses an entry whose path goes through a symbolic link already on disk', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR, 'Real'), { recursive: true });
    await mkdir(join(tempDir, 'outside'), { recursive: true });
    await symlink(join(tempDir, 'outside'), join(tempDir, KB_DIR, 'Away'), 'dir');
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'drop.zip', data: zipOf({ 'Away/x.md': 'away', 'Real/y.md': 'real' }) });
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
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'drop.zip', data: zipOf({ 'Sealed/q3/x.md': 'q3', 'Sealed/q4/x.md': 'q4', 'Away/y.md': 'away', 'open.md': 'open' }) });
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
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, filename: 'drop.zip', data: zipOf({ '.git/config': 'evil', 'fine.md': 'fine' }) });
    expect(outcomeAt(answer, '.git/config')).toMatchObject({ outcome: 'refused', error: 'invalid_entry' });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/fine.md`)).toMatchObject({ outcome: 'created' });
  });

  it('refuses a SINGLE file named after the git folder before any address is given', async () => {
    const base = await start();
    const res = await call(base, 'request_file_upload', { branch: DRAFT, path: `${KB_DIR}/Drop/.git`, size: 4 });
    expect(res.status).toBe(403);
    expect(await json<{ token?: string }>(res)).not.toHaveProperty('token');
    expect(batches).toEqual([]);
  });

  it('refuses an entry that CLAIMS more than one commit lands, without inflating it', async () => {
    const base = await start();
    // 200 MB declared, past the 100 MB one file may hold and the 128 MB one
    // commit lands. Judged on the header,
    // before `getData`, because a deflate stream expands by three orders of
    // magnitude and an entry inflated to be measured is an entry already held
    // in memory. The bytes behind this header are a handful.
    const bomb = zipWithDeclaredSize('bomb.md', 'tiny', 200 * 1024 * 1024);
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Bomb`, filename: 'bomb.zip', data: bomb });
    expect(outcomeAt(answer, 'bomb.md')).toMatchObject({ outcome: 'refused', error: 'too_large' });
    expect(outcomeAt(answer, 'bomb.md')?.message).toContain('one commit');
    expect(batches).toEqual([]);
  });

  it('refuses an entry that CLAIMS more than one file may hold, without inflating it, though the archive is under the total', async () => {
    const base = await start();
    // 100 MB and one byte declared: under the 128 MB the apply lands in one
    // commit, past the 100 MB one file may hold. A handful of bytes behind it.
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Big`, filename: 'big.zip', data: zipWithDeclaredSize('big.md', 'tiny', 100 * 1024 * 1024 + 1) });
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
    const bomb = zipWithDeclaredSize('bomb.md', 'a'.repeat(4 * 1024 * 1024), 0);
    expect(bomb.byteLength).toBeLessThan(16 * 1024);
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Bomb`, filename: 'bomb.zip', data: bomb });
    expect(outcomeAt(answer, 'bomb.md')).toMatchObject({ outcome: 'refused', error: 'unreadable_entry' });
    expect(outcomeAt(answer, 'bomb.md')?.message).toContain('declares an empty file');
    expect(answer.count).toBe(0);
    expect(batches).toEqual([]);
  });

  it('lands a file that really is empty', async () => {
    const base = await start();
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, filename: 'drop.zip', data: zipOf({ 'empty.md': '', 'full.md': 'x' }) });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/empty.md`)).toMatchObject({ outcome: 'created' });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/full.md`)).toMatchObject({ outcome: 'created' });
  });

  it('refuses the one entry that fails its checksum, and lands the others', async () => {
    const base = await start();
    const archive = zipOf({ 'bad.md': 'this entry will not match its checksum', 'fine.md': 'fine' });
    // The CRC field of the FIRST entry, in both of its headers: 14 bytes into
    // the local one, 16 into the central-directory one. A reader checks one or
    // the other depending on the entry's flags.
    const firstLocal = archive.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const firstCentral = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE((archive.readUInt32LE(firstLocal + 14) ^ 0xffffffff) >>> 0, firstLocal + 14);
    archive.writeUInt32LE((archive.readUInt32LE(firstCentral + 16) ^ 0xffffffff) >>> 0, firstCentral + 16);
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, filename: 'drop.zip', data: archive });
    expect(outcomeAt(answer, 'bad.md')).toMatchObject({ outcome: 'refused', error: 'unreadable_entry' });
    expect(outcomeAt(answer, `${KB_DIR}/Drop/fine.md`)).toMatchObject({ outcome: 'created' });
  });

  it('refuses an access.md that fails its checksum as that path\'s own outcome, and lands the rest', async () => {
    const base = await start();
    // `Team/access.md` sorts first, so it is the FIRST entry whose checksum is broken.
    const archive = zipOf({ 'Team/access.md': '---\nread:\n  - Finance\n---\n', 'Team/page.md': 'page' });
    const firstLocal = archive.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const firstCentral = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE((archive.readUInt32LE(firstLocal + 14) ^ 0xffffffff) >>> 0, firstLocal + 14);
    archive.writeUInt32LE((archive.readUInt32LE(firstCentral + 16) ^ 0xffffffff) >>> 0, firstCentral + 16);
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'drop.zip', data: archive });
    expect(answer.files.find((f) => f.path.endsWith('Team/access.md'))).toMatchObject({ outcome: 'refused' });
    expect(outcomeAt(answer, `${KB_DIR}/Team/page.md`)).toMatchObject({ outcome: 'created' });
    expect(batches).toEqual([[`${KB_DIR}/Team/page.md`]]);
  });

  it('lists 25 paths with the total, and all of them when asked', async () => {
    const base = await start();
    const entries: Record<string, string> = {};
    for (let i = 0; i < 60; i++) entries[`f${String(i).padStart(2, '0')}.md`] = `file ${i}\n`;
    const cut = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Many`, filename: 'many.zip', data: zipOf(entries) });
    expect(cut.total).toBe(60);
    expect(cut.count).toBe(60);
    expect(cut.files).toHaveLength(25);
    expect(cut.truncated).toBe(true);
    // Every one of the 60 landed, even though only 25 are named.
    expect(await readdir(join(tempDir, KB_DIR, 'Many'))).toHaveLength(60);

    const all = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Many`, filename: 'many.zip', data: zipOf(entries), mode: 'overwrite', all: true });
    expect(all.total).toBe(60);
    expect(all.files).toHaveLength(60);
    expect(all.truncated).toBeUndefined();
  });

  it('drops a macOS archive\'s sidecar entries without reporting them', async () => {
    const base = await start();
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, filename: 'mac.zip', data: zipOf({
      '__MACOSX/._SKILL.md': 'junk',
      '.DS_Store': 'junk',
      'SKILL.md': '# real\n',
    }) });
    expect(answer.total).toBe(1);
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Drop/SKILL.md`, outcome: 'created' }]);
  });

  // The archive `unzip-lands-as-one-commit.test.ts` extracts too: 5,000
  // metadata entries, which the archive's order puts before three files, so a
  // cap that counted the metadata would refuse every file.
  it('lands 3 files beside 5,000 macOS metadata entries whole: the metadata counts toward no cap', async () => {
    const base = await start();
    const zip = new AdmZip();
    for (let i = 0; i < 5_000; i++) zip.addFile(`__MACOSX/Mac/._f${String(i).padStart(4, '0')}.md`, Buffer.from('junk'));
    for (let i = 0; i < 3; i++) zip.addFile(`Mac/f${i}.md`, Buffer.from(`${i}\n`));
    const answer = await land(base, { branch: DRAFT, destination: KB_DIR, filename: 'mac.zip', data: zip.toBuffer() });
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
    /** Two entries of one name (`addFile` replaces a name it already has, so each is renamed after). */
    const twice = (): Buffer => {
      const zip = new AdmZip();
      zip.addFile('one', Buffer.from('first')).entryName = 'dup.md';
      zip.addFile('two', Buffer.from('second')).entryName = 'dup.md';
      return zip.toBuffer();
    };
    const created = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, filename: 'twice.zip', data: twice() });
    expect(created.files).toEqual([
      { path: `${KB_DIR}/Drop/dup.md`, outcome: 'created' },
      { path: `${KB_DIR}/Drop/dup.md`, outcome: 'refused', error: 'exists', message: expect.any(String) },
    ]);
    expect(await readFile(join(tempDir, KB_DIR, 'Drop/dup.md'), 'utf8')).toBe('first');

    const overwritten = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, mode: 'overwrite', filename: 'twice.zip', data: twice() });
    expect(overwritten.files).toEqual([
      { path: `${KB_DIR}/Drop/dup.md`, outcome: 'replaced' },
      { path: `${KB_DIR}/Drop/dup.md`, outcome: 'replaced' },
    ]);
    expect(batches.at(-1)).toEqual([`${KB_DIR}/Drop/dup.md`, `${KB_DIR}/Drop/dup.md`]);
    expect(await readFile(join(tempDir, KB_DIR, 'Drop/dup.md'), 'utf8')).toBe('second');
  });

  it('ignores a directory entry at the path of a file entry, as it ignores every directory entry, and lands the file', async () => {
    const base = await start();
    const answer = await land(base, { branch: DRAFT, destination: `${KB_DIR}/Drop`, filename: 'doc.zip', data: zipOf({ Doc: 'a file', 'Doc/': '' }) });
    expect(answer.files).toEqual([{ path: `${KB_DIR}/Drop/Doc`, outcome: 'created' }]);
    expect(answer.total).toBe(1);
  });

  it('refuses a path whose folder is a file', async () => {
    const base = await start();
    await mkdir(join(tempDir, KB_DIR), { recursive: true });
    await writeFile(join(tempDir, KB_DIR, 'page.md'), 'page');
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/page.md/a.zip`, size: 22 });
    await sendParts(base, issued, zipOf({}));
    const res = await call(base, 'apply_file_upload', { token: issued.token });
    expect(res.status).toBe(409);
    expect((await json<{ error: string }>(res)).error).toContain('is a file, not a folder');
  });

  it('refuses a path outside the repository', async () => {
    const base = await start();
    // The normaliser PLACES an unprefixed path under the checkout, so the
    // refusal is about one that cannot be rescued by any spelling.
    const res = await call(base, 'request_file_upload', { branch: DRAFT, path: `${KB_DIR}/../beside/a.md`, size: 1 });
    expect(res.status).toBe(400);
    expect(batches).toEqual([]);
  });

  it('refuses a token whose parts were never sent, and keeps it for them', async () => {
    const base = await start();
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 1 });
    const res = await call(base, 'apply_file_upload', { token: issued.token });
    expect(res.status).toBe(400);
    await sendParts(base, issued, Buffer.from('a'));
    expect((await apply(base, { token: issued.token })).count).toBe(1);
  });
});

describe('a token is good once, for one user, for a limited time', () => {
  /** A one-file upload requested and sent, not applied. */
  const sent = async (base: string, path = `${KB_DIR}/a.md`, data = Buffer.from('a')): Promise<Issued> => {
    const { body } = await requestUpload(base, { branch: DRAFT, path, size: data.byteLength });
    await sendParts(base, body, data);
    return body;
  };

  it('is refused the second time it is applied', async () => {
    const base = await start();
    const issued = await sent(base);
    expect((await apply(base, { token: issued.token })).count).toBe(1);
    const second = await call(base, 'apply_file_upload', { token: issued.token });
    expect(second.status).toBe(404);
    expect((await json<{ error: string }>(second)).error).toBe(UPLOAD_TOKEN_REFUSAL);
    // Nor does it give an address or take a part any more.
    expect((await partsPage(base, issued)).status).toBe(404);
    expect(await putPart(base, `${issued.uploadUrl}/parts/1`, Buffer.from('b'))).toBe(404);
  });

  it('is spent by an apply whose commit lands and whose push needs resolution', async () => {
    const base = await start();
    const issued = await sent(base);
    pushNeedsResolution = true;
    const first = await call(base, 'apply_file_upload', { token: issued.token });
    expect(first.status).toBe(409);
    expect((await json<{ kind?: string }>(first)).kind).toBe('push-needs-resolution');
    pushNeedsResolution = false;
    expect((await call(base, 'apply_file_upload', { token: issued.token })).status).toBe(404);
  });

  it('survives an apply refused because someone else holds its path: a 409 naming it, nothing landed', async () => {
    const base = await start();
    const issued = await sent(base, `${KB_DIR}/Held/drop.zip`, zipOf({ 'a.md': 'a', 'b.md': 'b' }));
    lockHeldBy = 'Bo';
    const held = await call(base, 'apply_file_upload', { token: issued.token });
    expect(held.status).toBe(409);
    expect(await json<{ kind?: string; path?: string }>(held)).toMatchObject({ kind: 'path-held', path: `${KB_DIR}/Held/a.md` });
    expect(batches).toEqual([]);
    lockHeldBy = undefined;
    expect((await apply(base, { token: issued.token })).count).toBe(2);
  });

  it('deletes the parts once it has been applied', async () => {
    const base = await start();
    const issued = await sent(base);
    expect(await readdir(uploadsDir)).toHaveLength(1);
    await apply(base, { token: issued.token });
    expect(await readdir(uploadsDir)).toEqual([]);
  });

  it('is refused when another user presents it, saying nothing about whether it exists', async () => {
    const owner = await start({ userId: 'owner', userEmail: 'owner@x' });
    const issued = await sent(owner);
    const stranger = await start({ userId: 'stranger', userEmail: 'stranger@x', store: uploads });
    const refused = await call(stranger, 'apply_file_upload', { token: issued.token });
    expect(refused.status).toBe(404);
    const { error } = await json<{ error: string }>(refused);
    expect(error).toBe(UPLOAD_TOKEN_REFUSAL);
    expect((await json<{ error: string }>(await call(stranger, 'apply_file_upload', { token: 'bevel-up_invented' }))).error).toBe(error);
    expect(batches).toEqual([]);
    // The stranger's attempt did not spend it.
    expect((await apply(owner, { token: issued.token })).count).toBe(1);
  });

  it('refuses an apply with no token at all', async () => {
    const base = await start();
    expect((await call(base, 'apply_file_upload', {})).status).toBe(400);
  });

  it('deletes an upload nobody applied, on its own, when the token expires', async () => {
    const base = await start({ ttlMs: 1_000, sweepEveryMs: 10 });
    const issued = await sent(base);
    expect(await readdir(uploadsDir)).toHaveLength(1);
    const deadline = Date.now() + 6_500;
    while (Date.now() < deadline && (await readdir(uploadsDir)).length > 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(await readdir(uploadsDir)).toEqual([]);
    expect((await call(base, 'apply_file_upload', { token: issued.token })).status).toBe(404);
  });

  it('takes no part after it has expired', async () => {
    const base = await start({ ttlMs: 300 });
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 1 });
    const { body } = await partsPage(base, issued);
    await new Promise((r) => setTimeout(r, 400));
    expect(await putPart(base, body.parts[0]!.url, Buffer.from('a'))).toBe(404);
    expect((await partsPage(base, issued)).status).toBe(404);
  });
});

describe('the sweep', () => {
  it('leaves the parts an apply is holding alone, even past the expiry', async () => {
    const base = await start({ ttlMs: 300 });
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 1 });
    await sendParts(base, issued, Buffer.from('a'));
    await uploads.claim(issued.token, 'u');
    await new Promise((r) => setTimeout(r, 400));
    await uploads.sweepNow();
    expect(await readdir(uploadsDir)).toHaveLength(1);
  });

  it('takes a folder a dead process left behind long ago, and nothing a live token names', async () => {
    const base = await start();
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 1 });
    await sendParts(base, issued, Buffer.from('a'));
    const orphan = join(uploadsDir, 'upload-orphan');
    await mkdir(orphan);
    const old = new Date(Date.now() - 13 * 60 * 60 * 1000);
    await utimes(orphan, old, old);
    await uploads.sweepNow();
    expect((await readdir(uploadsDir)).filter((n) => n === 'upload-orphan')).toEqual([]);
    expect(await readdir(uploadsDir)).toHaveLength(1);
  });

  it('deletes nothing once it is told to stop', async () => {
    await start({ ttlMs: 50 });
    const issued = await uploads.issue({ id: 'u' }, { branch: DRAFT, path: `${KB_DIR}/a.md`, said: `${KB_DIR}/a.md`, mode: 'create', size: 1, unzip: false, place: 'space' });
    await uploads.receivePart(issued.token, 1, (async function* () { yield Buffer.from('a'); })());
    await new Promise((r) => setTimeout(r, 100));
    const stop = new AbortController();
    stop.abort();
    await uploads.sweepNow(stop.signal);
    expect(await readdir(uploadsDir)).toHaveLength(1);
  });

  it('declares its sweep as a job that runs once across the deployment', async () => {
    await start();
    expect(uploads.jobs()).toEqual([expect.objectContaining({ name: 'agent-upload-sweep', runs: 'once' })]);
  });
});

describe('with several server-workers', () => {
  const plan = { branch: DRAFT, path: `${KB_DIR}/a.md`, said: `${KB_DIR}/a.md`, mode: 'create' as const, size: 5, unzip: false, place: 'space' as const };
  async function* bytes(text: string): AsyncIterable<Buffer> {
    yield Buffer.from(text);
  }

  /** Two workers' stores: their own objects, over the records and the staging folder they share. */
  async function twoWorkers(options: { maxOpenPerUser?: number } = {}): Promise<{ a: AgentUploadStore; b: AgentUploadStore }> {
    uploadsDir = await mkdtemp(join(tmpdir(), 'uploads-two-'));
    const shared = new MemorySharedState();
    const locks = new MemoryKeyedLock();
    const make = (): AgentUploadStore =>
      new AgentUploadStore({ accountExists: everyAccount, shared, locks, root: uploadsDir, publicBaseUrl: PUBLIC_BASE, tokenPrefix: 'bevel-up_', ...options });
    return { a: make(), b: make() };
  }

  it('one user asking both workers at once is held to the limit', async () => {
    const { a, b } = await twoWorkers({ maxOpenPerUser: 3 });
    const asked = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? a : b).issue({ id: 'user-1' }, plan)));
    expect(asked.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    await expect(a.issue({ id: 'user-2' }, plan)).resolves.toMatchObject({ token: expect.any(String) });
  });

  it('a token issued by one worker takes its parts on a second and is applied on a third request, anywhere', async () => {
    const { a, b } = await twoWorkers();
    const { token } = await a.issue({ id: 'u' }, plan);
    expect(await b.receivePart(token, 1, bytes('hello'))).toEqual({ part: 1, bytes: 5 });
    const claimed = await a.claim(token, 'u');
    expect(await readFile(claimed.absolutePath!, 'utf8')).toBe('hello');
    await b.consume(token);
    expect(await readdir(uploadsDir)).toEqual([]);
    await expect(a.claim(token, 'u')).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
  });

  it('of two applies arriving on two workers at once, one holds the token', async () => {
    const { a, b } = await twoWorkers();
    const { token } = await a.issue({ id: 'u' }, plan);
    await a.receivePart(token, 1, bytes('hello'));
    const outcomes = await Promise.allSettled([a.claim(token, 'u'), b.claim(token, 'u')]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
  });

  it('erasing an account removes its uploads on every worker, parts included, and nobody else\'s', async () => {
    const { a, b } = await twoWorkers();
    const erased = await a.issue({ id: 'erased' }, plan);
    const kept = await a.issue({ id: 'kept' }, plan);
    await a.receivePart(erased.token, 1, bytes('their'));
    await b.receivePart(kept.token, 1, bytes('mine!'));
    await agentTransferErasure([b]).before({ userId: 'erased' });
    await expect(a.claim(erased.token, 'erased')).rejects.toThrow(UPLOAD_TOKEN_REFUSAL);
    expect(await readdir(uploadsDir)).toHaveLength(1);
    expect(await readFile((await a.claim(kept.token, 'kept')).absolutePath!, 'utf8')).toBe('mine!');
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

  it('erasing an account drops its unfinished uploads in the bucket too', async () => {
    uploadsDir = await mkdtemp(join(tmpdir(), 'uploads-bucket-'));
    const storage = withBucket();
    const store = new AgentUploadStore({ accountExists: everyAccount, shared: new MemorySharedState(), locks: new MemoryKeyedLock(), root: uploadsDir, publicBaseUrl: PUBLIC_BASE, storage: () => storage });
    await store.issue({ id: 'erased' }, { ...plan, place: 'bucket' }, async () => ({ spaceId: SPACE, ...(await storage.startUpload(SPACE, null)) }));
    expect(bucket!.uploads.size).toBe(1);
    await store.forgetUser('erased');
    expect(bucket!.uploads.size).toBe(0);
  });
});

describe('the staging root', () => {
  it('refuses a boot that would stage uploads inside a workspace', async () => {
    const workspaces = await mkdtemp(join(tmpdir(), 'ws-root-'));
    try {
      for (const inside of [workspaces, join(workspaces, 'agent-uploads'), join(workspaces, 'a', 'b')]) {
        await expect(assertUploadsRootOutsideWorkspaces(inside, workspaces)).rejects.toThrow(/AGENT_UPLOADS_ROOT/);
      }
      const linked = join(workspaces, '..', `link-${basename(workspaces)}`);
      await symlink(workspaces, linked);
      try {
        await expect(assertUploadsRootOutsideWorkspaces(join(linked, 'uploads'), workspaces)).rejects.toThrow(/AGENT_UPLOADS_ROOT/);
      } finally {
        await rm(linked, { force: true });
      }
      await assertUploadsRootOutsideWorkspaces(join(workspaces, '..', 'agent-uploads'), workspaces);
    } finally {
      await rm(workspaces, { recursive: true, force: true });
    }
  });
});

describe('an upload is never readable through a file tool', () => {
  it('sits outside every workspace, and no path reaches it', async () => {
    const base = await start();
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/secret.md`, size: 12 });
    await sendParts(base, issued, Buffer.from('held outside'));
    const [stored] = await readdir(uploadsDir);
    const names = await json<{ entries: { name: string }[] }>(await call(base, 'list_files', { branch: DRAFT, path: KB_DIR }));
    expect((names.entries ?? []).map((e) => e.name)).not.toContain(stored);
    for (const path of [`${KB_DIR}/../../agent-uploads/${stored}/1`, `../${stored}`, `/${stored}`]) {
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
      const description = tools.find((t) => t.name === name)!.description;
      expect(description, name).toContain('request_file_upload');
      expect(description, name).toContain('apply_file_upload');
      expect(description, name).toMatch(/large, escape-heavy or binary/i);
    }
  });

  it('says why, and how, once: in the rules every file tool shares', () => {
    const rule = sharedFileRules(DEFAULT_KB_LAYOUT, '').find((r) => r.id === 'upload-route');
    expect(rule).toBeDefined();
    expect(rule!.body).toContain('`request_file_upload`');
    expect(rule!.body).toContain('`apply_file_upload`');
  });
});

describe('an apply takes the destination folder\'s turn', () => {
  it('lands its batch INSIDE the turn, over the folder of the path', async () => {
    const base = await start();
    await land(base, { branch: DRAFT, destination: `${KB_DIR}/Skills/my-skill`, filename: 'skill.zip', data: zipOf({ 'SKILL.md': '# s\n', 'docs/a.md': 'a' }) });
    expect(folderTurns).toEqual([`${KB_DIR}/Skills/my-skill`]);
    expect(batchTurnDepth).toEqual([1]);
  });

  it('lands nothing while another caller holds a turn over that subtree', async () => {
    const base = await start();
    const { body: issued } = await requestUpload(base, { branch: DRAFT, path: `${KB_DIR}/Pages/page.md`, size: 5 });
    await sendParts(base, issued, Buffer.from('mine\n'));
    let release!: () => void;
    folderTurnGate = new Promise<void>((resolve) => (release = resolve));
    const pending = apply(base, { token: issued.token });
    await Promise.race([folderTurnAsked, pending]);
    expect(folderTurns).toEqual([`${KB_DIR}/Pages`]);
    expect(batches).toEqual([]);
    release();
    expect((await pending).files).toEqual([{ path: `${KB_DIR}/Pages/page.md`, outcome: 'created' }]);
    expect(await readFile(join(tempDir, KB_DIR, 'Pages/page.md'), 'utf8')).toBe('mine\n');
  });
});

describe('a read-only deployment lands no upload', () => {
  const readOnly: IWriteAccess = {
    canWrite: async () => ({ ok: false, message: 'This workspace is read-only until an admin adds seats.' }),
  };

  it('refuses request_file_upload and apply_file_upload at the tool layer', async () => {
    const base = await start({ writeAccess: readOnly });
    for (const [tool, body] of [
      ['request_file_upload', { branch: DRAFT, path: `${KB_DIR}/a.md`, size: 1 }],
      ['apply_file_upload', { token: 'bevel-up_x' }],
    ] as const) {
      const res = await call(base, tool, body);
      expect(res.status, tool).toBe(403);
      expect(await json<{ code?: string }>(res), tool).toMatchObject({ code: READ_ONLY_CODE });
    }
  });

  it('lands none of the parts of a token issued before the deployment went read-only', async () => {
    const writable = await start();
    const { body: issued } = await requestUpload(writable, { branch: DRAFT, path: `${KB_DIR}/Pages/notes.md`, size: 5 });
    const readOnlyServer = await start({ store: uploads, writeAccess: readOnly });
    await sendParts(readOnlyServer, issued, Buffer.from('hello'));
    expect((await call(readOnlyServer, 'apply_file_upload', { token: issued.token })).status).toBe(403);
    expect(batches).toEqual([]);
  });
});
