import { get as httpGet, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { PathTraversalError } from '../../../shared/domain-errors.js';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import type { IAccessControl } from '../../access/access-control.interface.js';
import type { VersionControlEventBus } from '../../version-control/event-bus.js';
import type { AuthService } from '../../auth/auth.service.js';
import { VersionControlDomainError } from '../../../shared/domain-errors.js';
import type { IAdminAccessService } from '../../admin/admin.interface.js';
import { createWorkspaceRoutes } from '../workspace.routes.js';
import { createAuthMiddleware, AUTH_COOKIE_NAME } from '../../auth/auth.middleware.js';
import type { ObjectLinkAnswer } from '../../file-storage/index.js';
import type { ICreatorAccess } from '../../access-model/creator.js';
import { FolderTooLargeError, type WorkspaceService } from '../workspace.service.js';

const stubCreatorAccess: ICreatorAccess = { grantForCreate: async () => {} };

/**
 * Contract test for the `?download=1` flavours of the workspace routes:
 *
 *   - GET /workspace/:id/file/raw?download=1  (single-file save)
 *   - GET /workspace/:id/folder/zip?download=1  (folder → zip save)
 *
 * Both are gated on the dedicated `Download` role in roles.yaml. Admin
 * status is fully orthogonal — being in the `Admin` role does NOT
 * implicitly grant Download; users must be listed under the `Download`
 * role to receive bytes. The inline branch of /file/raw (no flag) stays
 * open to every authenticated user so the PdfRenderer and image renderers
 * keep working for everyone.
 */

const USER_ID = 'user-1';
const USER = { id: USER_ID, email: 'alice@example.com', name: 'Alice' };
const WORKSPACE_ID = 'target-company-state';
const KB = 'knowledge-base';
const FILE_BYTES = Buffer.from('hello world');
const EARLIER_BYTES = Buffer.from([0x38, 0x42, 0x50, 0x53, 0x00, 0xff]);
const ZIP_BYTES = Buffer.from('PK\x03\x04 fake-zip-bytes');
/** The one token the stubbed auth service accepts, for the real-middleware cases. */
const COOKIE_TOKEN = 'cookie-session-token';

interface Harness {
  server: Server;
  baseUrl: string;
  canDownload: ReturnType<typeof vi.fn>;
  canReadBatch: ReturnType<typeof vi.fn>;
  canDownloadBatch: ReturnType<typeof vi.fn>;
  canWrite: ReturnType<typeof vi.fn>;
  createFolderZip: ReturnType<typeof vi.fn>;
  storedFileLinkAt: ReturnType<typeof vi.fn>;
  fileBytesAtChange: ReturnType<typeof vi.fn>;
}

async function makeHarness(opts: {
  canDownload: boolean;
  folderZip?: () => Promise<Buffer> | Buffer;
  /** The object storage's link to the file, when it keeps it. */
  storedAt?: string;
  /** When set, canDownload rejects with this error instead of returning a bool. */
  canDownloadError?: Error;
  /**
   * Mount the real auth middleware (Bearer, else the `bevel_token` cookie)
   * instead of the userId shim. For the cases about how an `<img>`, which
   * sends no Authorization header, gets through.
   */
  realAuth?: boolean;
}): Promise<Harness> {
  const canDownload = vi.fn(async () => {
    if (opts.canDownloadError) throw opts.canDownloadError;
    return opts.canDownload;
  });
  const canWrite = vi.fn();
  // The /file/raw route now read-gates before the download gate; these tests
  // exercise the download verb, so reads pass.
  const canReadBatch = vi.fn(async (_w: string, _e: string, paths: string[]) => new Map(paths.map((p) => [p, true])));
  // Every entry of a folder is judged for download too; by default each gets
  // the folder's own verdict.
  const canDownloadBatch = vi.fn(async (_w: string, _e: string, paths: string[]) =>
    new Map(paths.map((p) => [p, opts.canDownload])),
  );
  const accessControl: IAccessControl = {
    canWrite,
    canWriteBatch: vi.fn(),
    canRead: vi.fn(async () => true),
    canReadBatch,
    canDownload,
    canDownloadBatch,
    eligibleWriters: vi.fn(),
    eligibleWriterEmails: vi.fn(),
    invalidate: vi.fn(),
    findEmailByHash: vi.fn(),
    canWriteAtRef: vi.fn(),
    canWriteBatchAtRef: vi.fn(),
    eligibleWritersAtRef: vi.fn(),
    eligibleWritersForPathsAtRef: vi.fn(),
  } as unknown as IAccessControl;

  const createFolderZip = vi.fn(async () => {
    if (opts.folderZip) return opts.folderZip();
    return ZIP_BYTES;
  });

  // Partial<WorkspaceService> + final cast keeps the contract typed at the
  // call site (createWorkspaceRoutes wants a full WorkspaceService) while
  // letting us stub only the two methods these tests exercise.
  const storedFileLinkAt = vi.fn(async (_id: string, _path: string, as: (head: Buffer) => ObjectLinkAnswer, seconds: number) => {
    if (opts.storedAt === undefined) return null;
    const { contentType, disposition } = as(Buffer.alloc(0));
    return { url: `${opts.storedAt}?${new URLSearchParams({ contentType, disposition, seconds: String(seconds) })}`, bytes: 11, sha256: null, state: 'key@v1' };
  });
  const workspaceServiceMock: Partial<WorkspaceService> = {
    storedFileLinkAt,
    readFileBinary: vi.fn(async () => FILE_BYTES),
    createFolderZip,
  };
  const workspaceService = workspaceServiceMock as WorkspaceService;

  const authServiceMock: Partial<AuthService> = {
    getUserById: vi.fn(async () => USER),
    verifyToken: vi.fn((token: string) => {
      if (token !== COOKIE_TOKEN) throw new Error('bad token');
      return { userId: USER_ID, email: USER.email };
    }) as unknown as AuthService['verifyToken'],
  };
  // A session is accepted only for an account that is on; this one is.
  authServiceMock.resolveSession = vi.fn(async (token: string) => authServiceMock.verifyToken!(token));
  const authService = authServiceMock as AuthService;

  const fileBytesAtChange = vi.fn(async () => ({ bytes: EARLIER_BYTES, blobId: 'b'.repeat(40) }));
  const versionControlService = { fileBytesAtChange } as unknown as IVersionControlService;
  const eventBus = {} as unknown as VersionControlEventBus;

  const app = express();
  app.use(express.json());
  if (opts.realAuth) {
    app.use('/api', createAuthMiddleware(authService));
  } else {
    app.use('/api', (req, _res, next) => {
      req.userId = USER_ID;
      next();
    });
  }
  app.use('/api', createWorkspaceRoutes(
    workspaceService,
    authService,
    versionControlService,
    eventBus,
    accessControl,
    testKbContext({ kbDirName: KB }),
    stubCreatorAccess,
    // Not exercised here — only `.bevelignore`'s tree visibility consults it.
    { isAdmin: async () => false } as unknown as IAdminAccessService,
    new NodeFs(),
  ));

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  // `server.address()` returns `AddressInfo | string | null`. The string
  // branch is for Unix-domain sockets and the null branch for an
  // unbound listener — neither can happen here (we awaited `listen(0,
  // ...)` on a TCP port), so a narrow + throw is sufficient and avoids
  // the `as any` lint.
  const addr = server.address();
  if (addr === null || typeof addr === 'string') {
    throw new Error(`Unexpected server.address() shape: ${JSON.stringify(addr)}`);
  }
  const port = (addr as AddressInfo).port;
  return { server, baseUrl: `http://127.0.0.1:${port}`, canDownload, canReadBatch, canDownloadBatch, canWrite, createFolderZip, storedFileLinkAt, fileBytesAtChange };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
}

describe('GET /workspace/:id/file/raw — ?download=1 gated on Download role', () => {
  let h: Harness | null = null;
  afterEach(async () => { if (h) await closeServer(h.server); h = null; });

  describe('a file the object storage keeps', () => {
    const STORED = 'https://bucket.test/kept/key';
    const get = (path: string, more = '') =>
      fetch(`${h!.baseUrl}/api/workspace/${WORKSPACE_ID}/file/raw?path=${encodeURIComponent(path)}${more}`, { redirect: 'manual' });
    const answeredAs = (res: Response) => Object.fromEntries(new URL(res.headers.get('location')!).searchParams);

    it('is answered with its signed link, as an image to show and as a file to save', async () => {
      h = await makeHarness({ canDownload: true, storedAt: STORED });
      const shown = await get('Knowledge/pic.svg');
      expect(shown.status).toBe(302);
      expect(shown.headers.get('location')!.startsWith(`${STORED}?`)).toBe(true);
      expect(shown.headers.get('cache-control')).toBe('no-store');
      // The storage sends no sandbox: opened in a tab, an SVG is saved, never run.
      expect(answeredAs(shown)).toEqual({ contentType: 'image/svg+xml', disposition: expect.stringMatching(/^attachment; filename="pic\.svg"/), seconds: '900' });
      expect(answeredAs(await get('Knowledge/pic.png'))).toEqual({ contentType: 'image/png', disposition: 'inline', seconds: '900' });
      // Saved to disk, an SVG would run its scripts: it goes out as bytes.
      const saved = answeredAs(await get('Knowledge/pic.svg', '&download=1'));
      expect(saved.contentType).toBe('application/octet-stream');
      expect(saved.disposition).toContain("attachment; filename=\"pic.svg\"");
    });

    it('gives no link to a download the caller may not make', async () => {
      h = await makeHarness({ canDownload: false, storedAt: STORED });
      const res = await get('Knowledge/master.psd', '&download=1');
      expect(res.status).toBe(403);
      expect(res.headers.get('location')).toBeNull();
      expect(h.storedFileLinkAt).not.toHaveBeenCalled();
    });

    it('is not linked to in place of an earlier version', async () => {
      h = await makeHarness({ canDownload: true, storedAt: STORED });
      const ref = 'a'.repeat(40);
      const res = await get('Knowledge/master.psd', `&ref=${ref}`);
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(EARLIER_BYTES)).toBe(true);
      expect(h.fileBytesAtChange).toHaveBeenCalledWith(WORKSPACE_ID, `${KB}/Knowledge/master.psd`, ref, 'after');
      expect(h.storedFileLinkAt).not.toHaveBeenCalled();
    });
  });

  it('user with Download role gets 200 + attachment disposition + bytes', async () => {
    h = await makeHarness({ canDownload: true });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/file/raw?path=${encodeURIComponent('Knowledge/Foo.md')}&download=1`,
    );
    expect(res.status).toBe(200);
    const dispo = res.headers.get('content-disposition');
    expect(dispo).toBeTruthy();
    expect(dispo).toContain('attachment');
    expect(dispo).toContain(`filename*=UTF-8''${encodeURIComponent('Foo.md')}`);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.equals(FILE_BYTES)).toBe(true);
    // canDownload is path-scoped now; the route strips the kbDirName prefix
    // before consulting the access service (mirrors useFileAccess on the
    // frontend), so the resolver sees the repo-relative path.
    expect(h.canDownload).toHaveBeenCalledWith(WORKSPACE_ID, USER.email, 'Knowledge/Foo.md');
    // canWrite must NOT be consulted by the download gate — the two verbs
    // are independent.
    expect(h.canWrite).not.toHaveBeenCalled();
  });

  it('user without Download role gets 403 with no body bytes', async () => {
    h = await makeHarness({ canDownload: false });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/file/raw?path=${encodeURIComponent('Knowledge/Foo.md')}&download=1`,
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Download permission required');
    expect(res.headers.get('content-disposition')).toBeNull();
  });

  it('inline view (no ?download flag) returns 200 for any authed user without consulting access-control', async () => {
    // Even a user with no download permission must be able to view PDFs /
    // images inline — that's the PdfRenderer happy path. The route must not
    // call canDownload at all on this branch.
    h = await makeHarness({ canDownload: false });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/file/raw?path=${encodeURIComponent('Knowledge/Foo.md')}`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBeNull();
    expect(h.canDownload).not.toHaveBeenCalled();
  });

  it('answers with the status and payload of a failed download check, and never hangs', async () => {
    // Regression guard: if `canDownload` throws inside requireDownloadPermission
    // and we don't catch it, the async rejection bubbles past Express and the
    // request hangs. The route answers with the error's own status and
    // payload, as every other route does.
    const configErr = new VersionControlDomainError('Access-control config is invalid: the rules could not be read', 500, {
      accessConfigErrors: ["Knowledge/Sales/access.md: unknown role 'Product Manager'"],
    });
    h = await makeHarness({ canDownload: true, canDownloadError: configErr });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/file/raw?path=${encodeURIComponent('Knowledge/Foo.md')}&download=1`,
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; accessConfigErrors?: string[] };
    expect(body.error).toContain('Access-control config is invalid');
    expect(body.accessConfigErrors?.[0]).toContain("unknown role 'Product Manager'");
  });

  it('forces SVG to octet-stream when downloading (anti-XSS), preserves image/svg+xml inline', async () => {
    h = await makeHarness({ canDownload: true });
    const dl = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/file/raw?path=${encodeURIComponent('icon.svg')}&download=1`,
    );
    expect(dl.headers.get('content-type')).toBe('application/octet-stream');

    await closeServer(h.server);
    h = await makeHarness({ canDownload: false });
    const inline = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/file/raw?path=${encodeURIComponent('icon.svg')}`,
    );
    expect(inline.headers.get('content-type')).toBe('image/svg+xml');
    // Inline keeps the real type so the image renderer's blob still paints,
    // and is sandboxed so the same URL opened as a tab cannot run its own
    // <script> against this origin.
    expect(inline.headers.get('content-security-policy')).toBe('sandbox');
  });

  // Everything else served inline is passive, and a blanket sandbox on, say, a
  // PDF would cost the viewer its own controls for nothing.
  it('sandboxes only SVG — other inline files carry no CSP', async () => {
    h = await makeHarness({ canDownload: true });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/file/raw?path=${encodeURIComponent('Knowledge/Foo.md')}`,
    );
    expect(res.headers.get('content-security-policy')).toBeNull();
  });
});

/**
 * What makes a markdown image a plain `<img>`: the tag carries only the auth
 * cookie, and the response is cacheable by that one browser, revalidated with
 * an ETag, and never stored by a shared cache.
 */
describe('GET /workspace/:id/file/raw — caching and cookie auth, for the <img> tags a page emits', () => {
  let h: Harness | null = null;
  afterEach(async () => { if (h) await closeServer(h.server); h = null; });

  const inlineUrl = (base: string) =>
    `${base}/api/workspace/${WORKSPACE_ID}/file/raw?path=${encodeURIComponent('Knowledge/assets/shot.png')}`;

  it('marks an inline response private and revalidated: a shared cache never stores it, a browser asks before reusing it', async () => {
    h = await makeHarness({ canDownload: false });
    const res = await fetch(inlineUrl(h.baseUrl));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
  });

  it('marks a download the same way', async () => {
    h = await makeHarness({ canDownload: true });
    const res = await fetch(`${inlineUrl(h.baseUrl)}&download=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
  });

  it('answers 304 with no body to a matching If-None-Match, so a revisited page costs no bytes', async () => {
    h = await makeHarness({ canDownload: false });
    const first = await fetch(inlineUrl(h.baseUrl));
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    // A plain client for the revalidation. Node's `fetch` adds
    // `Cache-Control: no-cache` to any conditional request, and Express
    // honours that by answering in full; a browser revalidating an <img>
    // sends the If-None-Match alone (or with `max-age=0` on a reload).
    const again = await new Promise<{ status: number; bytes: number }>((resolve, reject) => {
      httpGet(inlineUrl(h!.baseUrl), { headers: { 'If-None-Match': etag! } }, (res) => {
        let bytes = 0;
        res.on('data', (chunk: Buffer) => { bytes += chunk.length; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, bytes }));
        res.on('error', reject);
      }).on('error', reject);
    });
    expect(again.status).toBe(304);
    expect(again.bytes).toBe(0);
  });

  it('serves a request that carries only the bevel_token cookie, the way an <img> asks', async () => {
    h = await makeHarness({ canDownload: false, realAuth: true });
    const res = await fetch(inlineUrl(h.baseUrl), {
      headers: { cookie: `${AUTH_COOKIE_NAME}=${COOKIE_TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(FILE_BYTES)).toBe(true);
  });

  it('refuses the same request with no credential at all', async () => {
    h = await makeHarness({ canDownload: false, realAuth: true });
    const res = await fetch(inlineUrl(h.baseUrl));
    expect(res.status).toBe(401);
  });
});

describe('GET /workspace/:id/folder/zip — gated on Download role', () => {
  let h: Harness | null = null;
  afterEach(async () => { if (h) await closeServer(h.server); h = null; });

  it('user with Download role gets a 200 zip with attachment disposition', async () => {
    h = await makeHarness({ canDownload: true });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/folder/zip?path=${encodeURIComponent('Knowledge/Sales')}&download=1`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // The archive holds one caller's verdicts, so a shared cache never keeps it.
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const dispo = res.headers.get('content-disposition');
    expect(dispo).toBeTruthy();
    expect(dispo).toContain('attachment');
    expect(dispo).toContain(`filename*=UTF-8''${encodeURIComponent('Sales.zip')}`);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.equals(ZIP_BYTES)).toBe(true);
    // The access decision and the zip are made on the SAME path: the
    // unprefixed request is placed inside the repository first, the download
    // verb is resolved on its repo-relative form, and the service is handed the
    // repository path it was judged as.
    expect(h.canDownload).toHaveBeenCalledWith(WORKSPACE_ID, USER.email, 'Knowledge/Sales');
    expect(h.createFolderZip.mock.calls[0]!.slice(0, 2)).toEqual([WORKSPACE_ID, `${KB}/Knowledge/Sales`]);
  });

  it('judges every file the zip would pack: unreadable ones and undownloadable ones are left out', async () => {
    h = await makeHarness({ canDownload: true });
    // What the service finds under the folder; the route's filter decides.
    const found = ['Knowledge/Sales/open.md', 'Knowledge/Sales/hidden.md', 'Knowledge/Sales/no-save.md'];
    h.canReadBatch.mockImplementation(async (_w: string, _e: string, paths: string[]) =>
      new Map(paths.map((p) => [p, p !== 'Knowledge/Sales/hidden.md'])),
    );
    h.canDownloadBatch.mockImplementation(async (_w: string, _e: string, paths: string[]) =>
      new Map(paths.map((p) => [p, p !== 'Knowledge/Sales/no-save.md'])),
    );
    let packed: ReadonlySet<string> | null = null;
    h.createFolderZip.mockImplementation(
      async (_id: string, _p: string, include: (paths: string[]) => Promise<ReadonlySet<string>>) => {
        packed = await include(found);
        return ZIP_BYTES;
      },
    );

    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/folder/zip?path=${encodeURIComponent('Knowledge/Sales')}&download=1`,
    );

    expect(res.status).toBe(200);
    expect([...packed!]).toEqual(['Knowledge/Sales/open.md']);
    // Read first, then download on what is readable: a file the caller may
    // not see is never asked about for download, so nothing about it is
    // computed or counted.
    expect(h.canReadBatch).toHaveBeenCalledWith(WORKSPACE_ID, USER.email, found);
    expect(h.canDownloadBatch).toHaveBeenCalledWith(WORKSPACE_ID, USER.email, [
      'Knowledge/Sales/open.md',
      'Knowledge/Sales/no-save.md',
    ]);
    // The count covers the readable file left out, not the hidden one.
    expect(res.headers.get('x-withheld-files')).toBe('1');
  });

  it('user without Download role gets 403 and no zip is built', async () => {
    h = await makeHarness({ canDownload: false });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/folder/zip?path=${encodeURIComponent('Knowledge/Sales')}&download=1`,
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Download permission required');
    expect(h.createFolderZip).not.toHaveBeenCalled();
  });

  it('requires ?download=1 — a stray inline call is rejected with 400', async () => {
    // Folder zip is download-only; refuse the inline shape so the URL contract
    // matches the file route and there's no ambiguity about what should happen.
    h = await makeHarness({ canDownload: true });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/folder/zip?path=${encodeURIComponent('Knowledge/Sales')}`,
    );
    expect(res.status).toBe(400);
    expect(h.createFolderZip).not.toHaveBeenCalled();
  });

  it('maps FolderTooLargeError to 413 with the limit-bearing message', async () => {
    h = await makeHarness({
      canDownload: true,
      folderZip: async () => { throw new FolderTooLargeError(500 * 1024 * 1024); },
    });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/folder/zip?path=${encodeURIComponent('Big')}&download=1`,
    );
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('524288000');
  });

  it('maps a traversal refusal to 403 — by its TYPE, not by its wording', async () => {
    h = await makeHarness({
      canDownload: true,
      folderZip: async () => { throw new PathTraversalError(); },
    });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/folder/zip?path=${encodeURIComponent(`${KB}/Knowledge/Sales`)}&download=1`,
    );
    expect(res.status).toBe(403);
  });

  it('refuses a climbing path itself, before the access check or the service', async () => {
    h = await makeHarness({ canDownload: true });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/folder/zip?path=${encodeURIComponent('../escape')}&download=1`,
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('outside the knowledge base repository');
    expect(h.canDownload).not.toHaveBeenCalled();
    expect(h.createFolderZip).not.toHaveBeenCalled();
  });

  it('maps Not a directory to 400 (user pointed at a file)', async () => {
    h = await makeHarness({
      canDownload: true,
      folderZip: async () => { throw new Error('Not a directory'); },
    });
    const res = await fetch(
      `${h.baseUrl}/api/workspace/${WORKSPACE_ID}/folder/zip?path=${encodeURIComponent('Knowledge/Foo.md')}&download=1`,
    );
    expect(res.status).toBe(400);
  });
});
