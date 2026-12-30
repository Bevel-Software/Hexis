import { primaryBranch } from '../../../__tests__/branch-refs.js';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import AdmZip from 'adm-zip';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalFilesystem } from '@mastra/core/workspace';
import { DEFAULT_KB_LAYOUT } from '@bevel-software/platform-shared';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { realDisk } from '../../../__tests__/real-disk.js';
import { AccessControlService, createToolHandlerFactory, type ToolBranchPort, VersionControlHooks, readAuthCookie } from '../../../__tests__/tool-wiring.js';
import { ToolRegistry } from '../../tool-registry/index.js';
import { ToolError, type ToolContext } from '../../tool-helpers/index.js';
import type { ToolAuth } from '../../tool-auth/index.js';
import { READ_ONLY_CODE, type IWriteAccess } from '../../write-access/index.js';
import { registerWorkspaceTools } from '../workspace.tools.js';
import { RoutineWritePolicyService } from '../routine-write-policy.js';
import { ToolDescriptionNotes } from '../agent-access.gate.js';
import { DocExtractService } from '../file-readers/doc-extract.service.js';
import { WorkerDocumentExtractor } from '../file-readers/extract-in-worker.js';
import { GitRunError } from '../../../shared/git.contract.js';
import { forCaller } from '../../../shared/http-errors.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { AgentDownloadStore, DOWNLOAD_TOKEN_REFUSAL } from '../agent-download.store.js';
import { attachmentDisposition, createAgentDownloadRoutes, createDownloadFetcherIdentifier } from '../agent-download.routes.js';
import jwt from 'jsonwebtoken';
import { buildDownload, DOWNLOAD_PERMISSION_REQUIRED, NOT_FOUND } from '../agent-download.builder.js';
import { storedFileGone } from '../../file-storage/index.js';
import { sharedFileRules } from '../../agent-instructions/index.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { MemorySharedState } from '../../../state-memory/index.js';
import { InProcessKeyedLock as MemoryKeyedLock } from '../../../shared/in-process-keyed-lock.js';
import { interruptingSharedState } from '../../../__tests__/interrupting-shared-state.js';
import { agentTransferErasure } from '../agent-transfer-erasure.js';

/**
 * `request_file_download` end to end, over the REAL access resolver on a
 * temporary knowledge base: every file judged on its own, a link per file and
 * a zip per folder, each link answering once.
 *
 * The four files under `Shared/` are the cases verified leaking from the app's
 * folder zip (2026-10-07): a file denying `download`, one denying `read`, a
 * nested `access.md` denying both, and a plain file. Ana holds `download` on
 * the folder; only the plain file (and the grant file itself) may go out.
 */

const KB = 'knowledge-base';
// The default branch: the one branch with a working copy (a draft is read from the repository, 4fa0b2562).
const BRANCH = primaryBranch('target-company-state');
const PUBLIC_BASE = 'https://kb.example.com';
/** Every id names an account: for the suites that are not about an account going away. */
const everyAccount = async (): Promise<boolean> => true;
const ANA = { id: 'user-ana', email: 'ana@x.io', name: 'Ana' };
const JWT_SECRET = 'test-secret';
/** An app session, signed as `/auth/login` signs one. */
const sessionOf = (userId: string): string => jwt.sign({ userId, email: `${userId}@x.io` }, JWT_SECRET, { expiresIn: '1h' });

/** Not a real PNG, but bytes no text reader would take for text. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x10, 0x80, 0x00, 0x01]);

const FILES: Record<string, string | Buffer> = {
  'roles.yaml': 'roles:\n  Admin:\n    - admin@x.io\n',
  'Shared/access.md': '---\n---\ndownload:\n  - Ana <ana@x.io>\n',
  'Shared/Open.md': '# open\n',
  'Shared/Node-Deny-Download.md': '---\ndownload:\n  - deny Ana <ana@x.io>\n---\n# no save\n',
  'Shared/Node-Deny-Read.md': '---\nread:\n  - deny Ana <ana@x.io>\n---\n# hidden\n',
  'Shared/Inner/access.md': '---\n---\nread:\n  - deny Ana <ana@x.io>\ndownload:\n  - deny Ana <ana@x.io>\n',
  'Shared/Inner/Plan.md': '# hidden plan\n',
  // Ana may read here, and download nothing.
  'Readable/access.md': '---\n---\nread:\n  - Ana <ana@x.io>\n',
  'Readable/Top.md': '# top\n',
  // A folder Ana may read (the rule above) whose one file she may not: the explorer keeps it, empty.
  'Readable/Deep/Secret.md': '---\nread:\n  - deny Ana <ana@x.io>\n---\n# deep secret\n',
  // A folder whose rules deny Ana `download`, holding a file whose own
  // frontmatter grants it: the file alone may go out, the folder's zip not.
  // A folder nobody granted Ana (read is default-deny, and no rule reaches it) whose one
  // file she may not read either: the explorer drops it, so for her it is not there.
  'Veiled/Secret.md': '---\nread:\n  - deny Ana <ana@x.io>\n---\n# secret\n',
  'Gated/access.md': '---\n---\nread:\n  - Ana <ana@x.io>\ndownload:\n  - deny Ana <ana@x.io>\n',
  'Gated/Open.md': '---\ndownload:\n  - Ana <ana@x.io>\n---\n# open inside a gated folder\n',
  'Pictures/access.md': '---\n---\ndownload:\n  - Ana <ana@x.io>\n',
  'Pictures/logo.png': PNG,
  'Pictures/sub/.gitkeep': '',
  'Pictures/.bevelignore': 'Ignored.md\n',
  'Pictures/Ignored.md': '# ignored\n',
};

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

interface Started {
  base: string;
  repo: string;
  downloadsRoot: string;
  store: AgentDownloadStore;
  readsHooked: string[];
}

interface StartOptions {
  files?: Record<string, string | Buffer>;
  scope?: 'read' | 'write';
  writeAccess?: IWriteAccess;
  ttlMs?: number;
  maxOpenPerUser?: number;
  /** Paths the deployment's read hook refuses. */
  hookRefuses?: (wsPath: string) => boolean;
  /** The branch port the composition root wires; absent, no existence check. */
  branches?: ToolBranchPort;
}

let servers: HttpServer[] = [];
let dirs: string[] = [];
let stores: AgentDownloadStore[] = [];

afterEach(async () => {
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
  servers = [];
  stores = [];
  for (const d of dirs) await rm(d, { recursive: true, force: true });
  dirs = [];
  vi.useRealTimers();
});

async function start(options: StartOptions = {}): Promise<Started> {
  const root = await mkdtemp(join(tmpdir(), 'agent-dl-ws-'));
  const downloadsRoot = await mkdtemp(join(tmpdir(), 'agent-dl-store-'));
  const docCache = await mkdtemp(join(tmpdir(), 'agent-dl-doc-'));
  dirs.push(root, downloadsRoot, docCache);
  const workspaceDir = join(root, workspaceIdForBranch(BRANCH));
  const repo = join(workspaceDir, KB);
  // A `.git` folder is what makes the service adopt the clone without cloning.
  await mkdir(join(repo, '.git'), { recursive: true });
  await writeFile(join(repo, '.git', 'config'), '[core]\n');
  for (const [rel, contents] of Object.entries(options.files ?? FILES)) {
    const abs = join(repo, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, contents);
  }
  const workspaceService = newWorkspaceService(
    root,
    'https://example.invalid/kb.git',
    testKbContext({ kbDirName: KB }),
    realDisk(),
  );
  const accessControl = new AccessControlService(workspaceService, KB, realDisk());
  const store = new AgentDownloadStore({
    accountExists: everyAccount,
    shared: new MemorySharedState(),
    locks: new MemoryKeyedLock(),
    root: downloadsRoot,
    publicBaseUrl: PUBLIC_BASE,
    tokenPrefix: 'bevel-down_',
    ...(options.ttlMs !== undefined ? { ttlMs: options.ttlMs } : {}),
    ...(options.maxOpenPerUser !== undefined ? { maxOpenPerUser: options.maxOpenPerUser } : {}),
  });
  stores.push(store);
  const hooks = new VersionControlHooks();
  const readsHooked: string[] = [];
  hooks.onAgentRead(async (op) => {
    readsHooked.push(op.wsPath ?? '');
    if (op.wsPath && options.hookRefuses?.(op.wsPath)) {
      throw new ToolError(`This session may not read ${op.wsPath}.`, 403);
    }
  });
  const fs = new LocalFilesystem({ basePath: workspaceDir, contained: true });
  const resolve = async (auth: ToolAuth, signal: AbortSignal, sessionId?: string): Promise<ToolContext> => ({
    user: ANA,
    scope: auth.scope,
    source: auth.source,
    sessionId,
    abortSignal: signal,
    workspaceService,
    versionControlService: {} as never,
    events: {} as never,
    getFilesystem: async () => fs,
  });
  const toolHandler = createToolHandlerFactory(resolve, options.writeAccess, options.branches);
  const fakeAuth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.toolAuth = { source: 'external', userId: ANA.id, scope: options.scope ?? 'write' };
    next();
  };
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerWorkspaceTools(
    new ToolRegistry(),
    router,
    fakeAuth,
    toolHandler,
    new DocExtractService(docCache, new WorkerDocumentExtractor()),
    accessControl,
    testKbContext({ kbDirName: KB }),
    { recoveryBotEmail: 'recovery-bot@bevel.local', hooks, notes: new ToolDescriptionNotes() },
    new RoutineWritePolicyService(),
    {} as never,
    undefined,
    undefined,
    undefined,
    store,
  );
  // The identifier the composition root wires, over REAL signed sessions and
  // a stand-in key store (`key_<user id>` is a connection key of that user).
  const identify = createDownloadFetcherIdentifier(
    {
      verifyToolToken: async (token) =>
        token.startsWith('key_') ? { ok: true, auth: { userId: token.slice(4) } } : { ok: false },
      verifySession: (token) => jwt.verify(token, JWT_SECRET) as { userId: string },
    },
    readAuthCookie,
  );
  router.use(createAgentDownloadRoutes({ downloads: store, identify }));
  app.use('/api', router);
  const server = await new Promise<HttpServer>((r) => {
    const s = app.listen(0, () => r(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, repo, downloadsRoot, store, readsHooked };
}

interface Answer {
  expiresAt: string | null;
  expiresInSeconds: number;
  files: { path: string; bytes: number; sha256: string; downloadUrl: string }[];
  folders: { path: string; bytes: number; downloadUrl: string; files: string[] }[];
  refused: { path: string; reason: string }[];
}

async function request(base: string, paths: string[]): Promise<{ status: number; body: Answer & { error?: string; code?: string } }> {
  const res = await fetch(`${base}/api/agent/tools/request_file_download`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ branch: BRANCH, paths }),
  });
  return { status: res.status, body: (await res.json()) as never };
}

/** The deployment's address for a link the store answered with its public base URL. */
const local = (base: string, url: string): string => url.replace(PUBLIC_BASE, base);
const fetchLink = (base: string, url: string, init?: RequestInit) => fetch(local(base, url), init);

describe('request_file_download: every file judged on its own', () => {
  it('answers a single image with one link and no zip, serving its bytes as image/png', async () => {
    const h = await start();
    const { status, body } = await request(h.base, [`${KB}/Pictures/logo.png`]);

    expect(status).toBe(200);
    expect(body.folders).toEqual([]);
    expect(body.refused).toEqual([]);
    expect(body.files).toHaveLength(1);
    expect(body.files[0]).toMatchObject({ path: `${KB}/Pictures/logo.png`, bytes: PNG.byteLength, sha256: sha(PNG) });
    expect(body.files[0]!.downloadUrl.startsWith(`${PUBLIC_BASE}/api/agent/downloads/bevel-down_`)).toBe(true);
    expect(body.expiresInSeconds).toBe(900);
    expect(Date.parse(body.expiresAt!)).toBeGreaterThan(Date.now());

    const res = await fetchLink(h.base, body.files[0]!.downloadUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="logo.png"; filename*=UTF-8\'\'logo.png');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const got = Buffer.from(await res.arrayBuffer());
    expect(got.equals(PNG)).toBe(true);
    expect(sha(got)).toBe(body.files[0]!.sha256);
  });

  it('includes the readable, downloadable files from the folder-zip leak cases, names the one it may not download, and leaves the unreadable ones out unnamed', async () => {
    const h = await start();
    const { status, body } = await request(h.base, [`${KB}/Shared`]);

    expect(status).toBe(200);
    // A folder's own access.md is no file of it to hand out: the platform ignores it wherever ignore rules are honoured (6a13f07e6).
    expect(body.files.map((f) => f.path).sort()).toEqual([`${KB}/Shared/Open.md`]);
    // A readable file the caller may not download is named: the explorer
    // shows it. The files they may not read are not — their names are what
    // the read model hides, and a folder answer must not list them.
    expect(body.refused).toEqual([{ path: `${KB}/Shared/Node-Deny-Download.md`, reason: DOWNLOAD_PERMISSION_REQUIRED }]);
    for (const hidden of ['Inner/Plan.md', 'Inner/access.md', 'Node-Deny-Read.md']) {
      expect(JSON.stringify(body)).not.toContain(hidden);
    }
    // A hidden file or FOLDER the caller NAMES is answered exactly as a missing one.
    const missing = await request(h.base, [`${KB}/Shared/Nope.md`, `${KB}/Shared/Node-Deny-Read.md`, `${KB}/Shared/Inner`, `${KB}/Shared/Nowhere`]);
    expect([...missing.body.refused].sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: `${KB}/Shared/Inner`, reason: NOT_FOUND },
      { path: `${KB}/Shared/Node-Deny-Read.md`, reason: NOT_FOUND },
      { path: `${KB}/Shared/Nope.md`, reason: NOT_FOUND },
      { path: `${KB}/Shared/Nowhere`, reason: NOT_FOUND },
    ]);
    expect(JSON.stringify(missing.body)).not.toContain('Plan');
    // As the explorer shows them: a folder the caller may not read with
    // nothing readable beneath it is dropped, so it is `not found`; a folder
    // they may read stays even when every file in it is kept from them, and
    // "holds no files", exactly as a folder with nothing in it at all.
    const veiled = await request(h.base, [`${KB}/Veiled`, `${KB}/Readable/Deep`, `${KB}/Pictures/sub`]);
    expect([...veiled.body.refused].sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: `${KB}/Pictures/sub`, reason: 'the folder holds no files' },
      { path: `${KB}/Readable/Deep`, reason: 'the folder holds no files' },
      { path: `${KB}/Veiled`, reason: NOT_FOUND },
    ]);
    expect(JSON.stringify(veiled.body)).not.toContain('Secret');

    // One zip for the folder, its entries at their full repository paths.
    expect(body.folders).toHaveLength(1);
    const folder = body.folders[0]!;
    expect(folder.path).toBe(`${KB}/Shared`);
    expect([...folder.files].sort()).toEqual([`${KB}/Shared/Open.md`]);
    const res = await fetchLink(h.base, folder.downloadUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="Shared.zip"; filename*=UTF-8\'\'Shared.zip');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const zip = new AdmZip(Buffer.from(await res.arrayBuffer()));
    const entries = zip.getEntries().map((e) => e.entryName).sort();
    expect(entries).toEqual(['Shared/Open.md']);
    // Every entry hashes as the manifest says.
    for (const f of body.files) {
      expect(sha(zip.getEntry(f.path.slice(KB.length + 1))!.getData())).toBe(f.sha256);
    }
    expect(folder.bytes).toBe(body.files.reduce((n, f) => n + f.bytes, 0));
  });

  it('refuses a readable file the caller may not download, and issues no link when nothing can be included', async () => {
    const h = await start();
    const { status, body } = await request(h.base, [`${KB}/Readable/Top.md`, `${KB}/Shared/Node-Deny-Read.md`, `${KB}/Gone.md`]);

    expect(status).toBe(200);
    expect(body).toEqual({
      expiresAt: null,
      expiresInSeconds: 0,
      files: [],
      folders: [],
      refused: [
        { path: `${KB}/Gone.md`, reason: NOT_FOUND },
        { path: `${KB}/Readable/Top.md`, reason: DOWNLOAD_PERMISSION_REQUIRED },
        { path: `${KB}/Shared/Node-Deny-Read.md`, reason: NOT_FOUND },
      ],
    });
    expect(await readdir(h.downloadsRoot)).toEqual([]);
    // Nothing issued, so nothing is held open against the cap.
    expect(await h.store.openRequestsOf(ANA.id)).toBe(0);
  });

  it('serves the other paths when one does not exist, and takes paths without the prefix', async () => {
    const h = await start();
    const { body } = await request(h.base, ['Missing/Thing.md', 'Shared/Open.md']);

    expect(body.refused).toEqual([{ path: `${KB}/Missing/Thing.md`, reason: NOT_FOUND }]);
    expect(body.files.map((f) => f.path)).toEqual([`${KB}/Shared/Open.md`]);
  });

  it('names a file once when it is asked for directly and inside a folder', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared/Open.md`, `${KB}/Shared`, `${KB}/Shared/Open.md`]);

    expect(body.files.filter((f) => f.path === `${KB}/Shared/Open.md`)).toHaveLength(1);
    expect(body.folders).toHaveLength(1);
    const zip = new AdmZip(Buffer.from(await (await fetchLink(h.base, body.folders[0]!.downloadUrl)).arrayBuffer()));
    expect(zip.getEntries().filter((e) => e.entryName === 'Shared/Open.md')).toHaveLength(1);
  });

  it('skips what the file explorer skips, and never reaches the git folder', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Pictures`, `${KB}/.git/config`]);

    const paths = body.files.map((f) => f.path);
    expect(paths).toContain(`${KB}/Pictures/logo.png`);
    expect(paths).not.toContain(`${KB}/Pictures/Ignored.md`);
    expect(paths.some((p) => p.endsWith('.gitkeep'))).toBe(false);
    expect(paths.some((p) => p.includes('.git/'))).toBe(false);
    expect(body.refused).toEqual([{ path: `${KB}/.git/config`, reason: NOT_FOUND }]);
    expect(body.folders[0]!.files).toEqual(paths);
  });

  it('honours the .bevelignore rules of the folders above a requested folder', async () => {
    const h = await start({
      files: {
        ...FILES,
        '.bevelignore': 'Pictures/Deep/Secret.md\nPictures/Gone/\n',
        'Pictures/Deep/Open.md': '# open\n',
        'Pictures/Deep/Secret.md': '# ignored from the root\n',
        'Pictures/Gone/Inside.md': '# in an ignored folder\n',
      },
    });
    const { body } = await request(h.base, [`${KB}/Pictures/Deep`, `${KB}/Pictures/Gone`]);

    expect(body.files.map((f) => f.path)).toEqual([`${KB}/Pictures/Deep/Open.md`]);
    expect(body.folders.map((f) => f.files)).toEqual([[`${KB}/Pictures/Deep/Open.md`]]);
    expect(body.refused).toEqual([{ path: `${KB}/Pictures/Gone`, reason: 'the folder holds no files' }]);
  });

  it('takes a path as written, without trimming the spaces around it', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared/Open.md `]);

    expect(body.files).toEqual([]);
    expect(body.refused).toHaveLength(1);
    expect(body.refused[0]!.path).not.toBe(`${KB}/Shared/Open.md`);
  });

  it('serves the bytes captured at request time, not a later save', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared/Open.md`]);
    await writeFile(join(h.repo, 'Shared/Open.md'), '# changed after the request\n');

    const got = await (await fetchLink(h.base, body.files[0]!.downloadUrl)).text();
    expect(got).toBe('# open\n');
  });
});

describe('a download link answers once', () => {
  it('refuses a second fetch, an unknown token, and another user\'s fetch with one and the same answer', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared/Open.md`, `${KB}/Shared/access.md`]);
    const [first, second] = body.files;

    expect((await fetchLink(h.base, first!.downloadUrl)).status).toBe(200);
    const again = await fetchLink(h.base, first!.downloadUrl);
    const unknown = await fetch(`${h.base}/api/agent/downloads/bevel-down_not-a-token`);
    const foreign = await fetchLink(h.base, second!.downloadUrl, { headers: { authorization: 'Bearer key_user-mallory' } });
    for (const res of [again, unknown, foreign]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: DOWNLOAD_TOKEN_REFUSAL });
    }
    expect(DOWNLOAD_TOKEN_REFUSAL).toContain('request_file_download');
    // The issuer's own credential is no obstacle — and a refused foreign fetch did not spend the link.
    const own = await fetchLink(h.base, second!.downloadUrl, { headers: { authorization: `Bearer key_${ANA.id}` } });
    expect(own.status).toBe(200);
  });

  it('refuses another user\'s signed-in session in every spelling, without spending the link', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared/Open.md`]);
    const url = local(h.base, body.files[0]!.downloadUrl);
    const token = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
    const mallory = sessionOf('user-mallory');

    const attempts = [
      // A session JWT as a bearer, on the path form and on the header form.
      await fetch(url, { headers: { authorization: `Bearer ${mallory}` } }),
      await fetch(`${h.base}/api/agent/downloads`, {
        headers: { authorization: `Bearer ${mallory}`, 'x-download-token': token },
      }),
      // The cookie a signed-in browser sends on its own.
      await fetch(url, { headers: { cookie: `bevel_token=${encodeURIComponent(mallory)}` } }),
    ];
    for (const res of attempts) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: DOWNLOAD_TOKEN_REFUSAL });
    }
    // None of those spent it: the owner's own session still gets the bytes.
    const own = await fetch(url, { headers: { authorization: `Bearer ${sessionOf(ANA.id)}` } });
    expect(own.status).toBe(200);
    expect(await own.text()).toBe('# open\n');
  });

  it('refuses a fetch whose bearer is the owner but whose cookie is someone else, without spending the link', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared/Open.md`]);
    const url = local(h.base, body.files[0]!.downloadUrl);

    const mixed = await fetch(url, {
      headers: {
        authorization: `Bearer key_${ANA.id}`,
        cookie: `bevel_token=${encodeURIComponent(sessionOf('user-mallory'))}`,
      },
    });
    expect(mixed.status).toBe(404);
    expect(await mixed.json()).toEqual({ error: DOWNLOAD_TOKEN_REFUSAL });
    const own = await fetch(url, {
      headers: { authorization: `Bearer key_${ANA.id}`, cookie: `bevel_token=${encodeURIComponent(sessionOf(ANA.id))}` },
    });
    expect(own.status).toBe(200);
  });

  it('names the attachment in both forms, encoding what RFC 5987 requires', () => {
    expect(attachmentDisposition("it's (a)*.md")).toBe(
      'attachment; filename="it\'s (a)*.md"; filename*=UTF-8\'\'it%27s%20%28a%29%2A.md',
    );
    expect(attachmentDisposition('Plän "x"\r\n.md')).toBe(
      'attachment; filename="Pl_n _x_.md"; filename*=UTF-8\'\'Pl%C3%A4n%20%22x%22.md',
    );
    expect(attachmentDisposition('')).toBe('attachment; filename="download"; filename*=UTF-8\'\'download');
  });

  it('serves a fetch whose credential identifies nobody, since the link is the credential', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared/Open.md`, `${KB}/Shared/access.md`]);

    const forged = jwt.sign({ userId: 'user-mallory' }, 'not-our-secret');
    expect((await fetchLink(h.base, body.files[0]!.downloadUrl, { headers: { authorization: `Bearer ${forged}` } })).status).toBe(200);
    expect((await fetchLink(h.base, body.files[1]!.downloadUrl, { headers: { authorization: 'Bearer junk' } })).status).toBe(200);
  });

  it('takes the token in an x-download-token header on the address without its last segment', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared/Open.md`]);
    const url = local(h.base, body.files[0]!.downloadUrl);
    const token = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));

    const res = await fetch(`${h.base}/api/agent/downloads`, { headers: { 'x-download-token': token } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('# open\n');
    expect((await fetch(url)).status).toBe(404);
    expect((await fetch(`${h.base}/api/agent/downloads`)).status).toBe(404);
  });

  it('does not spend a link on a HEAD probe', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared/Open.md`]);
    const url = body.files[0]!.downloadUrl;

    expect((await fetchLink(h.base, url, { method: 'HEAD' })).status).toBe(405);
    const res = await fetchLink(h.base, url);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('# open\n');
  });

  it('refuses an expired link the same way, and the sweep deletes bytes nobody fetched', async () => {
    const h = await start({ ttlMs: 50 });
    const { body } = await request(h.base, [`${KB}/Shared`]);
    expect((await readdir(h.downloadsRoot)).length).toBe(1);
    await new Promise((r) => setTimeout(r, 80));

    const res = await fetchLink(h.base, body.files[0]!.downloadUrl);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: DOWNLOAD_TOKEN_REFUSAL });
    await h.store.sweepNow();
    expect(await readdir(h.downloadsRoot)).toEqual([]);
  });

  it('a sweep told to stop deletes nothing, and the store starts no sweep of its own', async () => {
    const h = await start({ ttlMs: 50 });
    await request(h.base, [`${KB}/Shared`]);
    await new Promise((r) => setTimeout(r, 80));
    // The request has expired. Nothing sweeps unless the server-worker runs
    // the store's job: issuing another request does not.
    await request(h.base, [`${KB}/Shared`]);
    expect((await readdir(h.downloadsRoot)).length).toBe(2);
    // A sweep whose worker is stopping removes nothing more.
    const stop = new AbortController();
    stop.abort();
    await h.store.sweepNow(stop.signal);
    expect((await readdir(h.downloadsRoot)).length).toBe(2);
    await h.store.sweepNow();
    expect((await readdir(h.downloadsRoot)).length).toBe(1);
  });

  it('removes nothing more after a stop that lands while it is judging a link', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-stop-'));
    dirs.push(root);
    const stop = new AbortController();
    let sweeping = false;
    const store = new AgentDownloadStore({
      accountExists: everyAccount,
      // The stop arrives in the step that asks whether a fetch is still
      // sending and removes the link when none is: that step is one, and
      // nothing after it is done.
      shared: interruptingSharedState('update', () => {
        if (sweeping) stop.abort();
      }),
      locks: new MemoryKeyedLock(),
      root,
      publicBaseUrl: PUBLIC_BASE,
      ttlMs: 30,
    });
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'x.txt' };
    await store.withRequestSlot(ANA, (issue) => issue([artifact]));
    await new Promise((r) => setTimeout(r, 60));

    sweeping = true;
    await store.sweepNow(stop.signal);
    sweeping = false;

    expect(stop.signal.aborted).toBe(true);
    expect(await readdir(root)).toHaveLength(1);
    // Nothing was half removed: the same sweep, not stopped, takes all of it.
    await store.sweepNow();
    expect(await readdir(root)).toEqual([]);
  });

  /**
   * A request's time is up while a fetch of one of its links is still
   * sending. The sweep must leave the request and its bytes whole: the fetch
   * is reading them. Whether a link is being sent is asked in the step that
   * removes it, so a fetch that took the link first keeps everything, and
   * one that comes after the sweep removed it is refused.
   */
  it('leaves an expired request whole while a fetch is sending, and refuses a fetch of a link it removed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-sending-'));
    dirs.push(root);
    const store = new AgentDownloadStore({
      accountExists: everyAccount,
      shared: new MemorySharedState(),
      locks: new MemoryKeyedLock(),
      root,
      publicBaseUrl: PUBLIC_BASE,
      ttlMs: 40,
    });
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'x.txt' };
    const tokenOf = (url: string): string => decodeURIComponent(url.split('/').at(-1)!);

    // Taken by a fetch before its time ran out, and still being sent after.
    const sent = await store.withRequestSlot(ANA, (issue) => issue([artifact, artifact]));
    const claimed = await store.claim(tokenOf(sent.downloadUrls[0]!));
    await new Promise((r) => setTimeout(r, 80));
    await store.sweepNow();
    expect(await readFile(claimed.absolutePath, 'utf8')).toBe('bytes');
    expect(await readdir(root)).toHaveLength(1);
    // The fetch ends; the request has no fetch left and goes at the next sweep.
    await store.finish(tokenOf(sent.downloadUrls[0]!));
    await store.sweepNow();
    expect(await readdir(root)).toEqual([]);

    // Nobody fetching: the sweep removes the link, and a fetch after it is refused.
    const idle = await store.withRequestSlot(ANA, (issue) => issue([artifact]));
    await new Promise((r) => setTimeout(r, 80));
    await store.sweepNow();
    await expect(store.claim(tokenOf(idle.downloadUrls[0]!))).rejects.toThrow(DOWNLOAD_TOKEN_REFUSAL);
    expect(await readdir(root)).toEqual([]);
  });

  /**
   * Two links of one request, and its time runs out while a fetch of the
   * first is still sending. A fetch of the second arrives late and is
   * refused. Refusing it must remove nothing: the bytes of the first are in
   * the same place, and the fetch sending them is still reading.
   */
  it('a fetch refused because its link ran out removes nothing a fetch of another link is sending', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-late-fetch-'));
    dirs.push(root);
    const store = new AgentDownloadStore({
      accountExists: everyAccount,
      shared: new MemorySharedState(),
      locks: new MemoryKeyedLock(),
      root,
      publicBaseUrl: PUBLIC_BASE,
      ttlMs: 40,
    });
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'x.txt' };
    const tokenOf = (url: string): string => decodeURIComponent(url.split('/').at(-1)!);
    const issued = await store.withRequestSlot(ANA, (issue) => issue([artifact, artifact]));
    const sending = await store.claim(tokenOf(issued.downloadUrls[0]!));
    await new Promise((r) => setTimeout(r, 80));

    await expect(store.claim(tokenOf(issued.downloadUrls[1]!))).rejects.toThrow(DOWNLOAD_TOKEN_REFUSAL);
    // Given a moment, in case anything was set off to tidy up.
    await new Promise((r) => setTimeout(r, 20));
    expect(await readFile(sending.absolutePath, 'utf8')).toBe('bytes');
    expect(await store.openRequestsOf(ANA.id)).toBe(1);
  });

  /**
   * An erasure lists the account's requests and removes each. Between the
   * listing and the removal a slot it listed as reserved can be issued,
   * gaining links the listing does not name. Removed by what was listed, the
   * request and its bytes would go and the records of its links stay.
   */
  it('an erasure that listed a slot before it was issued removes the links it gained since', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-erase-stale-'));
    dirs.push(root);
    const real = new MemorySharedState();
    // The erasure's listing of the requests is answered when the test says so, with what it found when it was made.
    let answer: (() => void) | undefined;
    let hold = false;
    const shared: typeof real = Object.assign(Object.create(real) as typeof real, {
      store: ((declaration: { name: string }) => {
        const store = real.store(declaration);
        if (declaration.name !== 'agent-download-requests') return store;
        return new Proxy(store, {
          get: (target, property) => {
            const value = target[property as keyof typeof target] as unknown;
            if (typeof value !== 'function') return value;
            if (property !== 'entries' || !hold) return (value as (...args: unknown[]) => unknown).bind(target);
            return async () => {
              hold = false;
              const found = await target.entries();
              await new Promise<void>((resolve) => {
                answer = resolve;
              });
              return found;
            };
          },
        });
      }) as typeof real.store,
    });
    const store = new AgentDownloadStore({
      accountExists: everyAccount,
      shared,
      locks: new MemoryKeyedLock(),
      root,
      publicBaseUrl: PUBLIC_BASE,
    });
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'payslip.txt' };

    let listed: () => void = () => undefined;
    const whenListed = new Promise<void>((resolve) => (listed = resolve));
    let erasure: Promise<void> = Promise.resolve();
    // The erasure is another request's: begun from out here, once the slot is taken.
    let slotTaken: () => void = () => undefined;
    const begun = new Promise<void>((resolve) => (slotTaken = resolve)).then(() => {
      hold = true;
      erasure = store.forgetUser(ANA.id);
      // The listing is made at once and held; say so when it has been.
      void (async () => {
        while (answer === undefined) await new Promise((r) => setTimeout(r, 2));
        listed();
      })();
    });
    const built = store
      .withRequestSlot(ANA, async (issue) => {
        slotTaken();
        await begun;
        await whenListed;
        // Issued after the erasure listed the slot as reserved.
        return issue([artifact]);
      })
      .then(
        () => 'issued',
        () => 'refused',
      );
    await whenListed;
    expect(await built).toBe('issued');
    answer!();
    await erasure;

    expect(await real.store({ name: 'agent-download-requests' }).entries()).toEqual([]);
    expect(await real.store({ name: 'agent-download-artifacts' }).entries()).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  it('declares its sweep as a job that runs once across the deployment', async () => {
    const h = await start();
    expect(h.store.jobs().map(({ name, runs, everyMs }) => ({ name, runs, everyMs }))).toEqual([
      { name: 'agent-download-sweep', runs: 'once', everyMs: 60_000 },
    ]);
  });

  it('deletes the bytes of a request once every link of it has been fetched', async () => {
    const h = await start();
    const { body } = await request(h.base, [`${KB}/Shared`]);
    for (const url of [...body.files.map((f) => f.downloadUrl), body.folders[0]!.downloadUrl]) {
      await (await fetchLink(h.base, url)).arrayBuffer();
    }
    // `finish` runs as the response closes: wait for the state, not a fixed
    // number of milliseconds a loaded machine may need more of.
    const deadline = Date.now() + 5000;
    while ((await readdir(h.downloadsRoot)).length > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(await readdir(h.downloadsRoot)).toEqual([]);
    expect(await h.store.openRequestsOf(ANA.id)).toBe(0);
  });
});

describe('a folder is gated as a folder', () => {
  it("refuses a folder's zip when the folder denies download, though a file inside grants it; the file alone goes out", async () => {
    const h = await start();
    const folder = await request(h.base, [`${KB}/Gated`]);
    expect(folder.status).toBe(200);
    expect(folder.body.folders).toEqual([]);
    expect(folder.body.files).toEqual([]);
    expect(folder.body.refused).toEqual([{ path: `${KB}/Gated`, reason: DOWNLOAD_PERMISSION_REQUIRED }]);

    const file = await request(h.base, [`${KB}/Gated/Open.md`]);
    expect(file.status).toBe(200);
    expect(file.body.files.map((f) => f.path)).toEqual([`${KB}/Gated/Open.md`]);
  });
});

describe('limits', () => {
  it('refuses the whole request over 500 MB, naming the total and the limit, before reading a byte', async () => {
    const h = await start();
    // Sparse: 501 MB on paper, nothing on disk — the refusal is decided by size alone.
    await truncate(join(h.repo, 'Pictures/logo.png'), 501 * 1024 * 1024);
    const { status, body } = await request(h.base, [`${KB}/Pictures/logo.png`, `${KB}/Shared/Open.md`]);

    expect(status).toBe(413);
    const total = 501 * 1024 * 1024 + '# open\n'.length;
    expect(body.error).toContain(`${total} bytes`);
    expect(body.error).toContain(`${500 * 1024 * 1024} byte download limit`);
    expect(await readdir(h.downloadsRoot)).toEqual([]);
  });

  it('checks the size before any file is read', async () => {
    const readFile = vi.fn(async () => Buffer.from('x'));
    await expect(
      buildDownload([`${KB}/a.md`, `${KB}/b.md`], {
        kbDirName: KB,
        maxBytes: 10,
        maxFiles: 100,
        candidatesAt: async (p) => ({ kind: 'file', files: [{ path: p.slice(KB.length + 1), bytes: 6 }] }),
        canReadBatch: async (ps) => new Map(ps.map((p) => [p, true])),
        canDownloadBatch: async (ps) => new Map(ps.map((p) => [p, true])),
        notifyRead: async () => undefined,
        readFile,
        contentTypeOf: () => 'text/markdown',
      }),
    ).rejects.toMatchObject({ status: 413, details: { totalBytes: 12, maxBytes: 10 } });
    expect(readFile).not.toHaveBeenCalled();
  });

  /** Build deps over an in-memory tree: `tree` maps each requested path to the files under it. */
  const fakeDeps = (tree: Record<string, { path: string; bytes: number }[]>, maxBytes: number, maxFiles: number) => ({
    kbDirName: KB,
    maxBytes,
    maxFiles,
    candidatesAt: async (p: string) => ({ kind: 'folder' as const, files: tree[p] ?? [] }),
    canReadBatch: async (ps: string[]) => new Map(ps.map((p) => [p, true])),
    canDownloadBatch: async (ps: string[]) => new Map(ps.map((p) => [p, true])),
    notifyRead: async () => undefined,
    readFile: vi.fn(async () => Buffer.from('xxxx')),
    contentTypeOf: () => 'text/markdown',
  });

  it('counts a file in every requested folder that zips it, so overlapping folders cannot multiply the limit', async () => {
    const x = { path: 'a/x.md', bytes: 4 };
    const y = { path: 'a/b/y.md', bytes: 4 };
    const deps = fakeDeps({ [`${KB}/a`]: [x, y], [`${KB}/a/b`]: [y] }, 10, 100);
    // The files total 8, under the limit; the two zips together carry 12.
    await expect(buildDownload([`${KB}/a`, `${KB}/a/b`], deps)).rejects.toMatchObject({
      status: 413,
      details: { totalBytes: 12, maxBytes: 10 },
    });
    expect(deps.readFile).not.toHaveBeenCalled();
    // Either folder alone fits.
    const one = await buildDownload([`${KB}/a`], fakeDeps({ [`${KB}/a`]: [x, y] }, 10, 100));
    expect(one.folders).toHaveLength(1);
  });

  it('refuses a request holding more readable files than one request may carry, before reading any', async () => {
    const two = [{ path: 'a/1.md', bytes: 0 }, { path: 'a/2.md', bytes: 0 }];
    const deps = fakeDeps({ [`${KB}/a`]: two }, 10, 1);
    await expect(buildDownload([`${KB}/a`], deps)).rejects.toMatchObject({
      status: 413,
      details: { kind: 'download-too-many-files', maxFiles: 1 },
    });
    expect(deps.readFile).not.toHaveBeenCalled();
    // Only what the caller may read counts: the refusal must not tell them
    // how many files they cannot see.
    const oneHidden = { ...fakeDeps({ [`${KB}/a`]: two }, 10, 1), canReadBatch: async (ps: string[]) => new Map(ps.map((p) => [p, p === 'a/1.md'])) };
    const built = await buildDownload([`${KB}/a`], oneHidden);
    expect(built.files.map((f) => f.path)).toEqual([`${KB}/a/1.md`]);
    expect(built.refused).toEqual([]);
  });

  /** Build deps over two named files and the folder they are in; `linked` are the ones the object storage answers itself. */
  const withLinks = (linked: Record<string, { url: string; bytes: number; sha256: string } | Error>, maxBytes = 10) => {
    const sizes: Record<string, number> = { 'a/big.bin': 500, 'a/note.md': 4 };
    const files = Object.entries(sizes).map(([path, bytes]) => ({ path, bytes }));
    return {
      kbDirName: KB,
      maxBytes,
      maxFiles: 100,
      candidatesAt: async (p: string) => {
        if (p === `${KB}/a`) return { kind: 'folder' as const, files };
        const rel = p.slice(KB.length + 1);
        return rel in sizes ? { kind: 'file' as const, files: [{ path: rel, bytes: sizes[rel]! }] } : { kind: 'missing' as const };
      },
      canReadBatch: async (ps: string[]) => new Map(ps.map((p) => [p, true])),
      canDownloadBatch: async (ps: string[]) => new Map(ps.map((p) => [p, true])),
      notifyRead: async () => undefined,
      readFile: vi.fn(async (p: string) => Buffer.alloc(sizes[p.slice(KB.length + 1)]!, 1)),
      contentTypeOf: () => 'application/octet-stream',
      linkOf: vi.fn(async (p: string) => {
        const link = linked[p] ?? null;
        if (link instanceof Error) throw link;
        return link;
      }),
    };
  };
  const BIG = { url: 'https://bucket.test/kept/big', bytes: 500, sha256: 'abc' };

  it("answers a named file the object storage holds with the storage's link: it is not read, and counts toward no limit", async () => {
    const deps = withLinks({ [`${KB}/a/big.bin`]: BIG });
    // 500 bytes against a limit of 10: only the file that is read counts.
    const built = await buildDownload([`${KB}/a/big.bin`, `${KB}/a/note.md`], deps);
    expect(built.refused).toEqual([]);
    expect(built.files).toEqual([
      { path: `${KB}/a/big.bin`, bytes: 500, sha256: 'abc', downloadUrl: BIG.url },
      expect.objectContaining({ path: `${KB}/a/note.md`, bytes: 4 }),
    ]);
    expect(built.files[1]).not.toHaveProperty('downloadUrl');
    // One artifact: the file that has no link of its own.
    expect(built.artifacts.map((a) => a.filename)).toEqual(['note.md']);
    expect(deps.readFile.mock.calls.map(([p]) => p)).toEqual([`${KB}/a/note.md`]);
  });

  it('still packs such a file into the zip of a folder that was asked for with it, and asks for no link for a file only a folder holds', async () => {
    const deps = withLinks({ [`${KB}/a/big.bin`]: BIG }, 1000);
    const built = await buildDownload([`${KB}/a/big.bin`, `${KB}/a`], deps);
    expect(built.files.map((f) => [f.path, f.downloadUrl])).toEqual([
      [`${KB}/a/big.bin`, BIG.url],
      [`${KB}/a/note.md`, undefined],
    ]);
    expect(built.folders).toEqual([{ path: `${KB}/a`, bytes: 504, files: [`${KB}/a/big.bin`, `${KB}/a/note.md`] }]);
    expect(built.artifacts.map((a) => a.filename)).toEqual(['note.md', 'a.zip']);
    expect(deps.linkOf.mock.calls.map(([p]) => p)).toEqual([`${KB}/a/big.bin`]);
    // The folder alone: every file is read, as before.
    const alone = withLinks({ [`${KB}/a/big.bin`]: BIG }, 1000);
    await buildDownload([`${KB}/a`], alone);
    expect(alone.linkOf).not.toHaveBeenCalled();
  });

  it('leaves out a file the object storage no longer has, in its own words, and still hands over the rest', async () => {
    const deps = withLinks({ [`${KB}/a/big.bin`]: storedFileGone() });
    const built = await buildDownload([`${KB}/a/big.bin`, `${KB}/a/note.md`], deps);
    expect(built.files.map((f) => f.path)).toEqual([`${KB}/a/note.md`]);
    expect(built.refused).toEqual([{ path: `${KB}/a/big.bin`, reason: storedFileGone().message }]);
  });

  it('fails on a checkout another git command holds, rather than answering that the file is not there', async () => {
    const busy = forCaller(new GitRunError('git show failed: another git operation was using this working copy.', { exitCode: 128 }));
    const candidates = { ...withLinks({}), candidatesAt: async () => Promise.reject(busy) };
    await expect(buildDownload([`${KB}/a/note.md`], candidates)).rejects.toBe(busy);
    const bytes = { ...withLinks({}), readFile: async () => Promise.reject(busy) };
    await expect(buildDownload([`${KB}/a/note.md`], bytes)).rejects.toBe(busy);
  });

  it('counts calls still building against the cap, so parallel calls cannot all pass it', async () => {
    const h = await start({ maxOpenPerUser: 2 });
    const answers = await Promise.all([1, 2, 3, 4].map(() => request(h.base, [`${KB}/Shared/Open.md`])));

    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 429, 429]);
    expect(await readdir(h.downloadsRoot)).toHaveLength(2);
    expect(await h.store.openRequestsOf(ANA.id)).toBe(2);
  });

  it('refuses a nested slot for the same user instead of waiting on its own turn, and issues once per slot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-slot-'));
    dirs.push(root);
    const store = new AgentDownloadStore({
      accountExists: everyAccount,
      shared: new MemorySharedState(),
      locks: new MemoryKeyedLock(),
      root,
      publicBaseUrl: PUBLIC_BASE,
    });
    stores.push(store);
    const artifact = { data: Buffer.from('x'), contentType: 'text/plain', filename: 'x.txt' };

    // Would deadlock if the inner call queued behind the outer turn.
    await expect(
      store.withRequestSlot(ANA, () => store.withRequestSlot(ANA, async () => 'never')),
    ).rejects.toThrow('already held for the same user');
    // Another user's slot inside is refused too: two calls each holding one
    // user's turn and asking for the other's would wait on each other for ever.
    await expect(
      store.withRequestSlot(ANA, () => store.withRequestSlot({ id: 'user-bo' }, async () => 'never')),
    ).rejects.toThrow('take one slot per call');
    // Side by side, different users never wait on each other.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow = store.withRequestSlot(ANA, () => held);
    await expect(store.withRequestSlot({ id: 'user-bo' }, async () => 'ok')).resolves.toBe('ok');
    release();
    await slow;
    // Neither refused call, nor the two that issued nothing, left a slot taken.
    expect(await store.openRequestsOf(ANA.id)).toBe(0);

    await expect(
      store.withRequestSlot(ANA, async (issue) => {
        await issue([artifact]);
        return issue([artifact]);
      }),
    ).rejects.toThrow('issues once');
    expect(await store.openRequestsOf(ANA.id)).toBe(1);
  });

  it('gives the slot back when a call issues nothing', async () => {
    const h = await start({ maxOpenPerUser: 1 });
    expect((await request(h.base, [`${KB}/Gone.md`])).body.files).toEqual([]);
    expect(await h.store.openRequestsOf(ANA.id)).toBe(0);
    expect((await request(h.base, [`${KB}/Shared/Open.md`])).status).toBe(200);
  });

  it('holds a user to 10 open download requests, however many links each carries', async () => {
    const h = await start();
    const answers: Answer[] = [];
    for (let i = 0; i < 10; i++) {
      const ok = await request(h.base, [`${KB}/Shared`]);
      expect(ok.status).toBe(200);
      answers.push(ok.body);
    }
    const over = await request(h.base, [`${KB}/Shared/Open.md`]);
    expect(over.status).toBe(429);
    expect(over.body.error).toContain('10 open download requests');
    // A request whose links have all been fetched is no longer open.
    const first = answers[0]!;
    for (const url of [...first.files.map((f) => f.downloadUrl), first.folders[0]!.downloadUrl]) {
      await (await fetchLink(h.base, url)).arrayBuffer();
    }
    // Wait for the request to drop (the response's close runs `finish`),
    // not a fixed number of milliseconds.
    const deadline = Date.now() + 5000;
    while ((await h.store.openRequestsOf(ANA.id)) > 9 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect((await request(h.base, [`${KB}/Shared/Open.md`])).status).toBe(200);
  });

  it('a link issued through one server-worker is fetched through another, once', async () => {
    // Two workers' stores: their own objects, over the records, the lock and the folder they share.
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-two-'));
    dirs.push(root);
    const shared = new MemorySharedState();
    const locks = new MemoryKeyedLock();
    const make = (): AgentDownloadStore => new AgentDownloadStore({ accountExists: everyAccount, shared, locks, root, publicBaseUrl: PUBLIC_BASE });
    const a = make();
    const b = make();
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'x.txt' };

    const issued = await a.withRequestSlot(ANA, (issue) => issue([artifact, artifact]));
    const tokens = issued.downloadUrls.map((url) => decodeURIComponent(url.split('/').at(-1)!));
    expect(await b.openRequestsOf(ANA.id)).toBe(1);

    // Two fetches of one link arriving on two workers at once: one is served.
    const outcomes = await Promise.allSettled([a.claim(tokens[0]!), b.claim(tokens[0]!)]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    // The other link is fetched through the worker that did not issue it.
    const claimed = await b.claim(tokens[1]!);
    expect(claimed).toMatchObject({ filename: 'x.txt', bytes: 5 });
    // Finished on either worker, the request and its bytes are gone for both.
    await a.finish(tokens[1]!);
    await b.finish(tokens[0]!);
    expect(await readdir(root)).toEqual([]);
    expect(await a.openRequestsOf(ANA.id)).toBe(0);
  });

  it('erasing an account removes its requests on every worker, links and bytes included, and nobody else\'s', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-erase-'));
    dirs.push(root);
    const shared = new MemorySharedState();
    const locks = new MemoryKeyedLock();
    const make = (): AgentDownloadStore => new AgentDownloadStore({ accountExists: everyAccount, shared, locks, root, publicBaseUrl: PUBLIC_BASE });
    const a = make();
    const b = make();
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'payslip.txt' };
    const other = { id: 'user-other' };
    const theirs = await a.withRequestSlot(ANA, (issue) => issue([artifact]));
    const kept = await a.withRequestSlot(other, (issue) => issue([artifact]));
    const tokenOf = (url: string): string => decodeURIComponent(url.split('/').at(-1)!);

    // Asked of the worker that issued nothing: the records are shared.
    await agentTransferErasure([b]).before({ userId: ANA.id });

    await expect(a.claim(tokenOf(theirs.downloadUrls[0]!))).rejects.toThrow(DOWNLOAD_TOKEN_REFUSAL);
    expect(await a.openRequestsOf(ANA.id)).toBe(0);
    expect(await readdir(root)).toHaveLength(1);
    expect(await a.claim(tokenOf(kept.downloadUrls[0]!))).toMatchObject({ filename: 'payslip.txt' });
  });

  it('a request still being built when its account is erased issues nothing and leaves nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-erase-building-'));
    dirs.push(root);
    const shared = new MemorySharedState();
    const locks = new MemoryKeyedLock();
    const make = (): AgentDownloadStore => new AgentDownloadStore({ accountExists: everyAccount, shared, locks, root, publicBaseUrl: PUBLIC_BASE });
    const a = make();
    const b = make();
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'payslip.txt' };

    // The erasure is another request's, on another worker: started from out
    // here, and let in once the build is under way.
    let building: () => void = () => undefined;
    const erased = new Promise<void>((resolve) => (building = resolve)).then(() => b.forgetUser(ANA.id));
    await expect(
      a.withRequestSlot(ANA, async (issue) => {
        building();
        await erased;
        return issue([artifact]);
      }),
    ).rejects.toMatchObject({ status: 409 });

    expect(await readdir(root)).toEqual([]);
    expect(await b.openRequestsOf(ANA.id)).toBe(0);
    expect(await shared.store({ name: 'agent-download-artifacts' }).entries()).toEqual([]);
    expect(await shared.store({ name: 'agent-download-requests' }).entries()).toEqual([]);
  });

  /**
   * A call admitted a moment before its account was erased can reach the
   * store after the erasure has removed that account's requests. It must
   * leave nothing: the account is asked for in the step the slot is taken
   * in, which is the step the erasure removes in.
   */
  it('a call that reaches the store after its account was erased takes no slot and builds nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-after-erase-'));
    dirs.push(root);
    const shared = new MemorySharedState();
    const accounts = new Set([ANA.id]);
    const store = new AgentDownloadStore({
      shared,
      locks: new MemoryKeyedLock(),
      root,
      publicBaseUrl: PUBLIC_BASE,
      accountExists: async (id) => accounts.has(id),
    });
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'payslip.txt' };

    // The account goes, and the erasure's last pass with it.
    accounts.delete(ANA.id);
    await store.forgetUser(ANA.id);

    let built = false;
    await expect(
      store.withRequestSlot(ANA, async (issue) => {
        built = true;
        return issue([artifact]);
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(built).toBe(false);
    expect(await shared.store({ name: 'agent-download-requests' }).entries()).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  /**
   * An erasure's last pass runs after the account is gone. A server-worker
   * that dies between the two never makes it, and what a call issued in that
   * moment stays. The sweep finishes it: a request whose account no longer
   * exists goes at the next one, on whichever worker runs it.
   */
  it('the sweep removes what an erasure that was cut short left behind, and nobody else\'s', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-erase-cut-'));
    dirs.push(root);
    const other = { id: 'user-other' };
    const accounts = new Set([ANA.id, other.id]);
    const store = new AgentDownloadStore({
      shared: new MemorySharedState(),
      locks: new MemoryKeyedLock(),
      root,
      publicBaseUrl: PUBLIC_BASE,
      accountExists: async (id) => accounts.has(id),
    });
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'payslip.txt' };
    const tokenOf = (url: string): string => decodeURIComponent(url.split('/').at(-1)!);
    const theirs = await store.withRequestSlot(ANA, (issue) => issue([artifact]));
    const kept = await store.withRequestSlot(other, (issue) => issue([artifact]));
    // Both requests have their bytes: what the sweep removes below was really there.
    expect(await readdir(root)).toHaveLength(2);

    // The account goes; the pass that would have removed its request never ran.
    accounts.delete(ANA.id);
    await store.sweepNow();

    await expect(store.claim(tokenOf(theirs.downloadUrls[0]!))).rejects.toThrow(DOWNLOAD_TOKEN_REFUSAL);
    expect(await readdir(root)).toHaveLength(1);
    expect(await store.claim(tokenOf(kept.downloadUrls[0]!))).toMatchObject({ filename: 'payslip.txt' });
  });

  it('a sweep told to stop while it removes a gone account\'s request deletes nothing after that', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-erase-stop-'));
    dirs.push(root);
    const accounts = new Set([ANA.id]);
    const stop = new AbortController();
    let sweeping = false;
    const store = new AgentDownloadStore({
      // The stop arrives as the request's record is taken.
      shared: interruptingSharedState('take', () => {
        if (sweeping) stop.abort();
      }),
      locks: new MemoryKeyedLock(),
      root,
      publicBaseUrl: PUBLIC_BASE,
      accountExists: async (id) => accounts.has(id),
    });
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'payslip.txt' };
    await store.withRequestSlot(ANA, (issue) => issue([artifact]));

    accounts.delete(ANA.id);
    sweeping = true;
    await store.sweepNow(stop.signal);

    expect(stop.signal.aborted).toBe(true);
    // The bytes are still there: nothing was deleted after the stop.
    expect(await readdir(root)).toHaveLength(1);
  });

  it('a sweep that cannot ask whether an account exists removes nothing on that account', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const root = await mkdtemp(join(tmpdir(), 'agent-dl-erase-unasked-'));
      dirs.push(root);
      let reachable = true;
      const store = new AgentDownloadStore({
        shared: new MemorySharedState(),
        locks: new MemoryKeyedLock(),
        root,
        publicBaseUrl: PUBLIC_BASE,
        accountExists: async () => {
          if (!reachable) throw new Error('connection refused');
          return true;
        },
      });
      const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'x.txt' };
      await store.withRequestSlot(ANA, (issue) => issue([artifact]));
      reachable = false;
      await store.sweepNow();
      expect(await readdir(root)).toHaveLength(1);
    } finally {
      quiet.mockRestore();
    }
  });

  it('an erasure waits for a slot being taken, and removes it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-erase-waits-'));
    dirs.push(root);
    const shared = new MemorySharedState();
    // The slot's step is held open at the question about the account.
    let answerAccount: (exists: boolean) => void = () => undefined;
    let askedNow: () => void = () => undefined;
    const whenAsked = new Promise<void>((resolve) => (askedNow = resolve));
    const store = new AgentDownloadStore({
      shared,
      locks: new MemoryKeyedLock(),
      root,
      publicBaseUrl: PUBLIC_BASE,
      accountExists: () =>
        new Promise<boolean>((resolve) => {
          answerAccount = resolve;
          askedNow();
        }),
    });
    const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'payslip.txt' };
    let finishBuild: () => void = () => undefined;
    const call = store
      .withRequestSlot(ANA, async (issue) => {
        await new Promise<void>((resolve) => (finishBuild = resolve));
        return issue([artifact]);
      })
      .catch((err: unknown) => err);
    await whenAsked;
    // The erasure arrives while the slot is being taken: it has to wait.
    let erased = false;
    const erasure = store.forgetUser(ANA.id).then(() => (erased = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(erased).toBe(false);
    // The slot is taken (the account was still there when asked), and then removed.
    answerAccount(true);
    await erasure;
    expect(await shared.store({ name: 'agent-download-requests' }).entries()).toEqual([]);
    // The build finds its slot gone and issues nothing.
    finishBuild();
    expect(await call).toMatchObject({ status: 409 });
    expect(await readdir(root)).toEqual([]);
  });

  it('a link whose time runs out while its fetch waits to take it is refused, not served', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-late-claim-'));
    dirs.push(root);
    // The clock moves past the link's end between the fetch's look at the
    // request and the step that takes the link, as a wait for the database would.
    let late = 0;
    const clock = vi.spyOn(Date, 'now');
    const realNow = clock.getMockImplementation() ?? (() => performance.timeOrigin + performance.now());
    clock.mockImplementation(() => Math.floor(realNow()) + late);
    let claiming = false;
    try {
      const store = new AgentDownloadStore({
        accountExists: everyAccount,
        shared: interruptingSharedState(
          'update',
          () => {
            if (claiming) late = 20 * 60_000;
          },
          'before',
        ),
        locks: new MemoryKeyedLock(),
        root,
        publicBaseUrl: PUBLIC_BASE,
      });
      const artifact = { data: Buffer.from('bytes'), contentType: 'text/plain', filename: 'x.txt' };
      const issued = await store.withRequestSlot(ANA, (issue) => issue([artifact]));
      const token = decodeURIComponent(issued.downloadUrls[0]!.split('/').at(-1)!);

      claiming = true;
      await expect(store.claim(token)).rejects.toThrow(DOWNLOAD_TOKEN_REFUSAL);
    } finally {
      clock.mockRestore();
    }
  });

  it('counts a user\'s open requests across server-workers, calls still building included', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-dl-cap-'));
    dirs.push(root);
    const shared = new MemorySharedState();
    const locks = new MemoryKeyedLock();
    const make = (): AgentDownloadStore =>
      new AgentDownloadStore({ accountExists: everyAccount, shared, locks, root, publicBaseUrl: PUBLIC_BASE, maxOpenPerUser: 2 });
    const a = make();
    const b = make();
    const artifact = { data: Buffer.from('x'), contentType: 'text/plain', filename: 'x.txt' };
    const outcomes = await Promise.allSettled(
      [a, b, a, b].map((store) => store.withRequestSlot(ANA, (issue) => issue([artifact]))),
    );
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(2);
    expect(await readdir(root)).toHaveLength(2);
  });
});

describe('credentials, deployments and the read hook', () => {
  it('refuses a read-only credential before anything is built', async () => {
    const h = await start({ scope: 'read' });
    const { status, body } = await request(h.base, [`${KB}/Shared/Open.md`]);
    expect(status).toBe(403);
    // About the credential, not the deployment: the tool itself is a read.
    expect(body.error).toContain('read-only credential');
    expect(await readdir(h.downloadsRoot)).toEqual([]);
    expect(h.readsHooked).toEqual([]);
  });

  it('still serves a download on a read-only deployment: it is a read', async () => {
    const readOnly: IWriteAccess = { canWrite: async () => ({ ok: false, message: 'This deployment is read-only.' }) };
    const h = await start({ writeAccess: readOnly });
    const { status, body } = await request(h.base, [`${KB}/Shared/Open.md`]);
    expect(status).toBe(200);
    expect(body.code).not.toBe(READ_ONLY_CODE);
    expect(body.files).toHaveLength(1);
  });

  it('refuses a call that names no branch, or one that does not exist, before anything is captured', async () => {
    const h = await start({
      branches: { defaultBranch: () => BRANCH, isMissing: async (b) => b !== BRANCH },
    });
    const call = (body: Record<string, unknown>) =>
      fetch(`${h.base}/api/agent/tools/request_file_download`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    // `branch` is required in the tool's inputs: no default-branch fallback.
    const none = await call({ paths: [`${KB}/Shared/Open.md`] });
    expect(none.status).toBe(400);
    const missing = await call({ branch: 'nobody/never-made-this', paths: [`${KB}/Shared/Open.md`] });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ kind: 'branch-not-found', branch: 'nobody/never-made-this' });
    expect(await readdir(h.downloadsRoot)).toEqual([]);
    expect(h.readsHooked).toEqual([]);

    const { status, body } = await request(h.base, [`${KB}/Shared/Open.md`]);
    expect(status).toBe(200);
    expect(body.files).toHaveLength(1);
  });

  it('takes every included file to the read hook once, and lists a path the hook refuses', async () => {
    const h = await start({ hookRefuses: (p) => p.endsWith('/access.md') });
    // access.md named on its own: a folder's walk leaves it out (6a13f07e6).
    const { status, body } = await request(h.base, [`${KB}/Shared`, `${KB}/Shared/Open.md`, `${KB}/Shared/access.md`]);

    expect(status).toBe(200);
    // Only what passed the access rules reaches the hook, each path once.
    expect([...h.readsHooked].sort()).toEqual([`${KB}/Shared/Open.md`, `${KB}/Shared/access.md`]);
    expect(body.files.map((f) => f.path)).toEqual([`${KB}/Shared/Open.md`]);
    expect(body.refused).toContainEqual({
      path: `${KB}/Shared/access.md`,
      reason: `This session may not read ${KB}/Shared/access.md.`,
    });
    expect(body.folders[0]!.files).toEqual([`${KB}/Shared/Open.md`]);
  });
});

describe('what agents are told', () => {
  it('describes download beside upload in the shared rule on large and binary content', () => {
    const rule = sharedFileRules(DEFAULT_KB_LAYOUT, '').find((r) => r.id === 'upload-route')!;
    expect(rule.heading).toMatch(/download out/);
    expect(rule.body).toContain('`request_file_upload`');
    expect(rule.body).toContain('`request_file_download`');
    expect(rule.body).toContain('a link per file');
  });

  it('mounts the tool with a description that names the links, the refusals and the way back up', async () => {
    const registry = new ToolRegistry();
    registerWorkspaceTools(
      registry,
      express.Router(),
      (_q, _s, n) => n(),
      createToolHandlerFactory(async () => ({}) as never),
      {} as never,
      {} as never,
      testKbContext({ kbDirName: KB }),
      { recoveryBotEmail: 'r@x', hooks: new VersionControlHooks(), notes: new ToolDescriptionNotes() },
      new RoutineWritePolicyService(),
      {} as never,
      undefined,
      undefined,
      undefined,
      new AgentDownloadStore({
        accountExists: everyAccount,
        shared: new MemorySharedState(),
        locks: new MemoryKeyedLock(),
        root: tmpdir(),
        publicBaseUrl: PUBLIC_BASE,
      }),
    );
    const def = (await registry.listExternal()).find((t) => t.name === 'request_file_download');
    expect(def).toBeDefined();
    // The answer with no link carries `expiresAt: null`; the schema says so.
    expect((def!.outputs as { properties: Record<string, { type: unknown }> }).properties.expiresAt!.type).toEqual([
      'string',
      'null',
    ]);
    for (const phrase of ['`request_file_upload`', '`apply_file_upload`', 'x-download-token', 'not found', 'download permission required', '500 MB', 'ONCE']) {
      expect(def!.description, phrase).toContain(phrase);
    }
  });
});
