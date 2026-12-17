import jwt from 'jsonwebtoken';
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { TokenCrypto } from '../../../shared/token-crypto.js';
import { realFileReaders } from '../../../__tests__/real-readers.js';
import { ACCOUNT_DEACTIVATED_MESSAGE } from '../../auth/index.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { EmbedService, createEmbedSealCrypto, type EmbedConfig } from '../embed.service.js';
import type { EmbedSealCipher } from '../embed.interface.js';
import {
  EmbedAccessError,
  EmbedLockedError,
  EmbedNodeNotFoundError,
  EmbedTokenError,
} from '../embed.errors.js';
import { EmbedRefParseError } from '../embed-link.js';
import { resolveBeside } from '../embed.service.js';
import { embedPlaces } from './embed-places.js';
import { secondRepositorySpace } from '../../../__tests__/released-places.js';
import type { SpaceView } from '../../spaces/index.js';

const KB = 'knowledge-base';
const BRANCH = testKbContext().landingBranch;
const REPO = 'Data/Thing.md';
const WS = `${KB}/${REPO}`;
const PAGE = '# Thing\n\nWhat it is.\n';

const USER = { id: 'u-1', email: 'alice@bevel.software', name: 'Alice' };
const SIGNING_KEY = createHmac('sha256', 'test-jwt-secret').update('bevel-embed-token-v1').digest('hex');

function config(overrides: Partial<EmbedConfig> = {}): EmbedConfig {
  return {
    jwtSecret: 'test-jwt-secret',
    embedSharedSecret: 'shh',
    publicFrontendUrl: 'https://hexis.example',
    kbDirName: KB,
    ...overrides,
  };
}

interface Opts {
  canRead?: boolean;
  canWrite?: boolean;
  /** `undefined` = linked to USER; `null` = not linked to anybody. */
  linkedUserId?: string | null;
  acquired?: boolean;
  holderName?: string;
  files?: Record<string, string | Buffer>;
  emailDomainAllowed?: boolean;
  /** Whether the token's account is still on; `false` = an admin switched it off. */
  active?: boolean;
  openChangeRequest?: ReturnType<typeof vi.fn>;
  createBranch?: ReturnType<typeof vi.fn>;
  /** Whether origin already carries the viewer's suggestions branch. */
  remoteBranchExists?: boolean;
  config?: Partial<EmbedConfig>;
  resolveNodeId?: ((id: string) => Promise<string | null>) | null;
  /** The seal cipher the composition root would hand in; the real one by default. */
  sealCipher?: EmbedSealCipher;
  /** Further spaces, told to the context as the repository registry tells it. */
  spaces?: (kb: ReturnType<typeof testKbContext>) => SpaceView[];
}

function build(opts: Opts = {}) {
  const files: Record<string, string | Buffer> = opts.files ?? { [WS]: PAGE };
  const workspaceService = {
    getOrCreateForBranch: vi.fn(async (branch: string) => ({ id: encodeURIComponent(branch), kbDirName: KB })),
    readFileBinary: vi.fn(async (_id: string, wsPath: string) => {
      const found = files[wsPath];
      if (found === undefined) {
        const err = new Error(`ENOENT: ${wsPath}`) as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      return Buffer.isBuffer(found) ? found : Buffer.from(found, 'utf8');
    }),
    // The mint's existence check: a stat, never a read.
    isFile: vi.fn(async (_id: string, wsPath: string) => files[wsPath] !== undefined),
    writeFile: vi.fn(async () => undefined),
    // The service's per-path turn, as the real one runs `op`: one at a time
    // per path, callers in order. `turns` records what ran inside which turn.
    withPathTurn: vi.fn(async (_id: string, wsPath: string, op: () => Promise<unknown>) => {
      const before = turns.get(wsPath) ?? Promise.resolve();
      const mine = before.catch(() => undefined).then(op);
      turns.set(wsPath, mine);
      return mine;
    }),
  };
  const turns = new Map<string, Promise<unknown>>();
  const accessControl = {
    canRead: vi.fn(async () => opts.canRead ?? true),
    canWrite: vi.fn(async () => opts.canWrite ?? true),
  };
  const authService = {
    getUserById: vi.fn(async () => USER),
    isEmailDomainAllowed: vi.fn(() => opts.emailDomainAllowed ?? true),
    isActive: vi.fn(async () => opts.active ?? true),
  };
  const versionControlService = {
    // No live lock: a save takes it. The contention rules themselves are
    // exercised against the real lock in embed.service.lock.test.ts.
    getLock: vi.fn(async () => null),
    // The suggestions branch is created here, under the version-control service's own
    // branch-lifecycle lock, never straight through git.
    createBranch: opts.createBranch ?? vi.fn(async () => ({})),
    acquireLock: vi.fn(async () => ({
      acquired: opts.acquired ?? true,
      lock: { holderName: opts.holderName ?? 'Bob' },
    })),
    heartbeatLock: vi.fn(async () => undefined),
    releaseLock: vi.fn(async () => undefined),
    releaseLockNoCommit: vi.fn(async () => undefined),
    commitChanges: vi.fn(async () => ({ sha: 'deadbee' })),
    openChangeRequest: opts.openChangeRequest ?? vi.fn(async () => ({ number: 42 })),
  };
  const gitService = {
    // Origin has no suggestions branch yet unless a test says otherwise.
    remoteBranchExists: vi.fn(async () => opts.remoteBranchExists ?? false),
  };
  const accountLinks = {
    getUserId: vi.fn(async () => (opts.linkedUserId === undefined ? USER.id : opts.linkedUserId)),
    link: vi.fn(async () => undefined),
    listForUser: vi.fn(async () => [{ atlassianAccountId: 'acc-1', createdAt: new Date(0) }]),
    unlink: vi.fn(async () => true),
  };
  const embedConfig = config(opts.config);
  const kb = testKbContext({ kbDirName: KB });
  const more = opts.spaces?.(kb) ?? [];
  const service = new EmbedService(
    embedConfig,
    embedPlaces(kb, more),
    workspaceService as never,
    accessControl as never,
    authService as never,
    versionControlService as never,
    gitService as never,
    accountLinks as never,
    realFileReaders(),
    opts.sealCipher ?? createEmbedSealCrypto(embedConfig.jwtSecret),
    opts.resolveNodeId ?? null,
  );
  return { service, workspaceService, accessControl, authService, versionControlService, gitService, accountLinks };
}

/** The token a mint produced, decoded — so a test can assert on the claims. */
function claimsOf(token: string): Record<string, unknown> {
  return jwt.verify(token, SIGNING_KEY) as Record<string, unknown>;
}

describe('EmbedService: minting', () => {
  it('mints for a Hexis user — the MCP path — and names the embed page', async () => {
    const { service } = build();
    const { token, embedUrl } = await service.mintForUser({ userId: USER.id, reference: REPO });
    expect(embedUrl).toBe(`https://hexis.example/embed?token=${encodeURIComponent(token)}`);
    expect(claimsOf(token)).toMatchObject({ scope: 'embed', kind: 'user', sub: USER.id });
    expect((await service.viewerOf(token)).repoRelative).toBe(REPO);
  });

  /**
   * The token rides in the tool result and so in the chat transcript;
   * whoever holds it acts on that one file as its user until it expires.
   * Five minutes (Razvan, 2026-10-09): the chat view renews it through its
   * host when a call is refused, so a short life costs the reader nothing.
   */
  it('mints an open_page token that lives five minutes', async () => {
    const { service } = build();
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    const { iat, exp } = claimsOf(token) as { iat: number; exp: number };
    expect(exp - iat).toBe(5 * 60);
  });

  /** The connector frames `/embed` and has no host to renew through: its hour stands. */
  it('mints a connector token that keeps its one-hour lifetime', async () => {
    const { service } = build();
    const { token } = await service.mintToken({ accountId: 'acc-1', email: USER.email, reference: REPO });
    const { iat, exp } = claimsOf(token) as { iat: number; exp: number };
    expect(exp - iat).toBe(60 * 60);
  });

  /**
   * Both kinds are read by the same verification: each loads while it lives
   * and is refused as a token once it has run out — the user's after five
   * minutes, the connector's only after the hour.
   */
  it('reads both kinds while they live and refuses each once its own lifetime is over', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-09T10:00:00Z'));
      const { service } = build();
      const user = await service.mintForUser({ userId: USER.id, reference: REPO });
      const connector = await service.mintToken({ accountId: 'acc-1', email: USER.email, reference: REPO });

      vi.setSystemTime(new Date('2026-10-09T10:04:50Z'));
      await expect(service.loadFile(user.token)).resolves.toMatchObject({ repoRelative: REPO });

      vi.setSystemTime(new Date('2026-10-09T10:05:01Z'));
      await expect(service.loadFile(user.token)).rejects.toThrow(EmbedTokenError);
      await expect(service.loadFile(connector.token)).resolves.toMatchObject({ repoRelative: REPO });

      vi.setSystemTime(new Date('2026-10-09T11:00:01Z'));
      await expect(service.loadFile(connector.token)).rejects.toThrow(EmbedTokenError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('mints for an outside account — the connector path, unchanged', async () => {
    const { service } = build();
    const { token } = await service.mintToken({
      accountId: 'acc-1',
      email: 'alice@bevel.software',
      reference: `content: ${KB}/${REPO}#what`,
    });
    expect(claimsOf(token)).toMatchObject({ kind: 'atlassian', sub: 'acc-1' });
    expect((await service.viewerOf(token)).repoRelative).toBe(REPO);
    expect(await service.loadFile(token)).toMatchObject({ repoRelative: REPO, heading: 'what' });
  });

  it('keeps the token PSEUDONYMOUS — no address, no name', async () => {
    const { service } = build();
    const { token, embedUrl } = await service.mintToken({ accountId: 'acc-1', email: USER.email, reference: REPO });
    // The connector's host sizes its frame to the content: its view is told so.
    expect(embedUrl).toBe(`https://hexis.example/embed?token=${encodeURIComponent(token)}&sizing=content`);
    expect(JSON.stringify(claimsOf(token))).not.toContain(USER.email);
    expect(JSON.stringify(claimsOf(token))).not.toContain(USER.name);
  });

  it('refuses a reference whose file does not exist, so a dead link fails at mint time', async () => {
    const { service } = build();
    await expect(service.mintForUser({ userId: USER.id, reference: 'Data/Gone.md' })).rejects.toThrow(
      EmbedNodeNotFoundError,
    );
  });

  it('refuses an account whose email domain may not reach the knowledge base', async () => {
    const { service } = build({ emailDomainAllowed: false });
    await expect(
      service.mintToken({ accountId: 'acc-1', email: 'x@elsewhere.test', reference: REPO }),
    ).rejects.toThrow(EmbedAccessError);
  });

  it('refuses a node-id reference when no deployment resolver is registered', async () => {
    const { service } = build();
    await expect(service.mintForUser({ userId: USER.id, reference: 'hx-a-node' })).rejects.toThrow(
      EmbedRefParseError,
    );
  });

  /**
   * `readme` is the copy-link's id shape AND a legal root-level file. The
   * file that is really there wins — `open_page` has just read it by that
   * very path, and core has no id resolver to fall back on.
   */
  it('reads an extensionless root file as the path it is, not as a node id', async () => {
    const { service } = build({ files: { [`${KB}/readme`]: 'hello' } });
    const { token } = await service.mintForUser({ userId: USER.id, reference: 'readme' });
    expect((await service.viewerOf(token)).repoRelative).toBe('readme');
  });

  it('refuses a separator spelled %2F rather than decoding it into a real one', async () => {
    const { service } = build({ files: { [WS]: PAGE } });
    await expect(service.mintForUser({ userId: USER.id, reference: 'Data%2FThing.md' })).rejects.toThrow(
      EmbedRefParseError,
    );
    await expect(
      service.mintForUser({ userId: USER.id, reference: `https://hexis.example/workspace/main/${KB}/Data%2FThing.md` }),
    ).rejects.toThrow(EmbedRefParseError);
  });

  it('resolves a node-id reference through a deployment resolver when one is', async () => {
    const { service } = build({ resolveNodeId: async () => REPO });
    const { token } = await service.mintForUser({ userId: USER.id, reference: 'hx-a-node' });
    expect((await service.viewerOf(token)).repoRelative).toBe(REPO);
  });

  it('checks the shared secret in a way that rejects a wrong one and a wrong length', () => {
    const { service } = build();
    expect(service.sharedSecretConfigured()).toBe(true);
    expect(service.verifySharedSecret('shh')).toBe(true);
    expect(service.verifySharedSecret('shhh')).toBe(false);
    expect(service.verifySharedSecret('sh')).toBe(false);
    expect(service.verifySharedSecret(undefined)).toBe(false);
  });

  it('reports the shared-secret mint as unconfigured when no secret is set', () => {
    const { service } = build({ config: { embedSharedSecret: '' } });
    expect(service.sharedSecretConfigured()).toBe(false);
    expect(service.verifySharedSecret('')).toBe(false);
  });
});

describe('EmbedService: loading', () => {
  it('answers the file, the default branch and the app address', async () => {
    const { service } = build();
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    const view = await service.loadFile(token);
    expect(view).toMatchObject({
      nodeName: 'Thing',
      repoRelative: REPO,
      workspacePath: WS,
      kbDirName: KB,
      branch: BRANCH,
      content: PAGE,
      contentIsText: true,
      linked: true,
      canRead: true,
      canWrite: true,
    });
    // The app of its space, then the space path (D102).
    expect(view.appUrl).toBe('https://hexis.example/knowledge/Data/Thing.md');
  });

  it('carries the heading the agent named, so the view opens there', async () => {
    const { service } = build();
    const { token } = await service.mintForUser({ userId: USER.id, reference: `${REPO}#what-it-is` });
    const view = await service.loadFile(token);
    if (!view.canRead) throw new Error('Expected a readable page');
    expect(view.heading).toBe('what-it-is');
    // The WHOLE page, still: the heading says where to start reading, and a
    // save writes the file the way the app's file page writes it.
    expect(view.content).toBe(PAGE);
    expect(view.appUrl).toContain('#what-it-is');
  });

  /**
   * The embed renders EVERY type the app renders, so the load has to say
   * which ones carry text and which ones are bytes a renderer fetches. The
   * answer comes from the same reader registry `read_file` dispatches on, so
   * it cannot disagree with what a read of the file returns.
   */
  it.each([
    ['markdown', 'Data/Thing.md', true],
    ['an HTML page', 'Pages/Report.html', true],
    ['a CSV', 'Data/rows.csv', true],
    ['an image', 'Shots/diagram.png', false],
    ['a PDF', 'Docs/Report.pdf', false],
    ['a Word document', 'Docs/Spec.docx', false],
  ])('says whether %s is text or bytes', async (_label, repo, isText) => {
    const { service } = build({ files: { [`${KB}/${repo}`]: 'bytes' } });
    const { token } = await service.mintForUser({ userId: USER.id, reference: repo });
    const view = await service.loadFile(token);
    if (!view.canRead) throw new Error('Expected a readable page');
    expect(view.contentIsText).toBe(isText);
    // A byte renderer is handed NO content — it reads `/api/embed/raw` under
    // this same token, which keeps a document out of a JSON payload.
    if (!isText) expect(view.content).toBe('');
  });

  it('shows NOTHING of the file to an identity that does not resolve, but still says so', async () => {
    const { service } = build({ linkedUserId: null });
    const { token } = await service.mintToken({ accountId: 'acc-1', reference: `${REPO}#what` });
    expect(await service.loadFile(token)).toEqual(gatedView(false));
  });

  it('shows NOTHING of the file to a viewer who may not read it', async () => {
    const { service } = build({ canRead: false });
    const { token } = await service.mintForUser({ userId: USER.id, reference: `${REPO}#what` });
    expect(await service.loadFile(token)).toEqual(gatedView(true));
  });

  /**
   * Two pages closed to the viewer answer alike, every field of it, `linkUrl`
   * included: comparing them tells the viewer nothing. The link page carries
   * no token; the view adds the one it holds.
   */
  it.each([
    ['not linked', { linkedUserId: null }],
    ['linked without read', { canRead: false }],
  ] as const)('answers the same for two different pages the viewer may not read (%s)', async (_label, opts) => {
    const other = 'Elsewhere/Deeper/Report.pdf';
    const { service } = build({ ...opts, files: { [WS]: PAGE, [`${KB}/${other}`]: Buffer.from([1]) } });
    const p = await service.mintToken({ accountId: 'acc-1', reference: REPO });
    const q = await service.mintToken({ accountId: 'acc-1', reference: `${other}#intro` });
    const [viewP, viewQ] = [await service.loadFile(p.token), await service.loadFile(q.token)];
    expect(p.token).not.toBe(q.token);
    expect(viewP).toEqual(viewQ);
    expect(JSON.stringify(viewP)).toBe(JSON.stringify(viewQ));
    expect(viewP.linkUrl).toBe('https://hexis.example/embed/link');
  });

  it('never reports write access without read access', async () => {
    const { service, accessControl } = build({ canRead: false, canWrite: true });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    expect((await service.loadFile(token)).canWrite).toBe(false);
    // And the write question is not even asked once read has said no.
    expect(accessControl.canWrite).not.toHaveBeenCalled();
  });

  it.each([
    ['a garbage token', 'not-a-token'],
    ['a token signed with another key', jwt.sign({ scope: 'embed', kind: 'user', sub: 'u', repoRelative: REPO }, 'other')],
    ['a token with the wrong scope', jwt.sign({ scope: 'session', kind: 'user', sub: 'u', repoRelative: REPO }, SIGNING_KEY)],
    ['a token with no subject', jwt.sign({ scope: 'embed', repoRelative: REPO }, SIGNING_KEY)],
  ])('refuses %s', async (_label, token) => {
    const { service } = build();
    await expect(service.loadFile(token)).rejects.toThrow(EmbedTokenError);
  });

  it('refuses an EXPIRED token', async () => {
    const { service } = build();
    const expired = jwt.sign(
      { scope: 'embed', kind: 'user', sub: USER.id, repoRelative: REPO },
      SIGNING_KEY,
      { expiresIn: -10 },
    );
    await expect(service.loadFile(expired)).rejects.toThrow(EmbedTokenError);
  });

  /**
   * An embed token is derived from the JWT secret with a fixed label, so it
   * cannot be replayed as a session JWT nor the reverse. The derivation is
   * part of the token format: a session token must be refused here.
   */
  it('refuses a token signed with the JWT secret itself', async () => {
    const { service } = build();
    const session = jwt.sign(
      { scope: 'embed', kind: 'user', sub: USER.id, repoRelative: REPO },
      'test-jwt-secret',
    );
    await expect(service.loadFile(session)).rejects.toThrow(EmbedTokenError);
  });

  /**
   * A token minted by the release BEFORE the subject was generalised keyed
   * the identity on `accountId` alone. Those live two hours, so an upgrade
   * would otherwise expire every open Atlassian panel on the spot.
   */
  it('still reads a token from the release before the subject was generalised', async () => {
    const { service, accountLinks } = build();
    const legacy = jwt.sign({ scope: 'embed', accountId: 'acc-legacy', repoRelative: REPO }, SIGNING_KEY);
    const view = await service.loadFile(legacy);
    expect(view.linked).toBe(true);
    expect(accountLinks.getUserId).toHaveBeenCalledWith('acc-legacy');
  });
});

/** What a viewer who is not linked, or may not read, is answered — for any page. */
function gatedView(linked: boolean) {
  return {
    linked,
    canRead: false,
    canWrite: false,
    linkUrl: 'https://hexis.example/embed/link',
    appUrl: 'https://hexis.example/',
    kbDirName: KB,
    // No branch either: which repository keeps a page is about the page.
    branch: '',
    content: '',
  };
}

/** Seal `contents` as JSON, as the service seals a place, under the seal key `build()`'s secret derives. */
function sealWithServerKey(contents: unknown): string {
  const key = createHmac('sha256', 'test-jwt-secret').update('bevel-embed-path-seal-v1').digest('hex');
  return new TokenCrypto(key).encrypt(JSON.stringify(contents));
}

/** The decoded payload of a token, without verifying it — what anyone holding the frame's address can read. */
function payloadOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('EmbedService: the token carries no readable path', () => {
  const CLOSED = 'Secret-Plans/Merger-Target.md';
  const CLOSED_WS = `${KB}/${CLOSED}`;

  it.each([
    ['open_page, by path', 'user', CLOSED, null],
    ['the connector, by path', 'atlassian', CLOSED, null],
    ['open_page, by id', 'user', 'hx-merger-target', CLOSED],
    ['the connector, by id', 'atlassian', 'hx-merger-target', CLOSED],
  ] as const)('seals the path and heading in a token minted by %s', async (_label, kind, reference, resolvesTo) => {
    const { service } = build({
      files: { [CLOSED_WS]: '# Merger\n' },
      resolveNodeId: resolvesTo ? async (id) => (id === 'hx-merger-target' ? resolvesTo : null) : null,
    });
    const { token } =
      kind === 'user'
        ? await service.mintForUser({ userId: USER.id, reference: `${reference}#terms` })
        : await service.mintToken({ accountId: 'acc-1', reference: `${reference}#terms` });
    const payload = payloadOf(token);
    expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'kind', 'scope', 'seal', 'sub']);
    expect(payload).toMatchObject({ scope: 'embed', kind });
    const raw = JSON.stringify(payload);
    for (const part of [CLOSED, 'Secret-Plans', 'Merger-Target', 'Merger', 'Secret', '.md', KB, 'terms']) {
      expect(raw).not.toContain(part);
    }
    // Only the server opens it, and every operation still finds the page and its heading.
    expect((await service.viewerOf(token)).repoRelative).toBe(CLOSED);
    expect(await service.loadFile(token)).toMatchObject({ repoRelative: CLOSED, heading: 'terms' });
  });

  it('seals the same path differently every time, so two tokens cannot be compared for it', async () => {
    const { service } = build();
    const a = payloadOf((await service.mintForUser({ userId: USER.id, reference: REPO })).token);
    const b = payloadOf((await service.mintForUser({ userId: USER.id, reference: REPO })).token);
    expect(a.seal).not.toBe(b.seal);
  });

  it('opens to no heading when the reference named none', async () => {
    const { service } = build();
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    expect(Object.keys(payloadOf(token)).sort()).toEqual(['exp', 'iat', 'kind', 'scope', 'seal', 'sub']);
    expect(await service.loadFile(token)).not.toHaveProperty('heading');
  });

  it('seals and opens through the cipher it is handed, and refuses a token that cipher cannot open', async () => {
    // A stand-in for the contract, not for TokenCrypto: the service holds no cipher of its own.
    const sealCipher: EmbedSealCipher = {
      encrypt: vi.fn((plain: string) => `stand-in:${Buffer.from(plain).toString('base64')}`),
      decrypt: vi.fn((sealed: string) => {
        if (!sealed.startsWith('stand-in:')) throw new Error('not sealed by this cipher');
        return Buffer.from(sealed.slice('stand-in:'.length), 'base64').toString();
      }),
    };
    const { service } = build({ sealCipher });
    const { token } = await service.mintForUser({ userId: USER.id, reference: `${REPO}#terms` });
    expect(payloadOf(token).seal).toMatch(/^stand-in:/);
    expect(await service.loadFile(token)).toMatchObject({ repoRelative: REPO, heading: 'terms' });
    expect(sealCipher.decrypt).toHaveBeenCalled();
    const { token: foreign } = await build().service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.viewerOf(foreign)).rejects.toBeInstanceOf(EmbedTokenError);
  });

  /** A seal that does not open is a token this server did not mint: refused as one, everywhere. */
  it.each([
    ['garbage', () => 'not-a-seal'],
    ['missing its IV and tag', (seal: string) => seal.split(':')[2]!],
    ['an IV and a tag with no ciphertext', (seal: string) => `${seal.split(':').slice(0, 2).join(':')}:`],
    ['altered by one byte', (seal: string) => {
      const [iv, tag, ct] = seal.split(':');
      const raw = Buffer.from(ct!, 'base64');
      raw[raw.length - 1] ^= 0x01;
      return `${iv}:${tag}:${raw.toString('base64')}`;
    }],
    ['sealed under another secret', (_seal: string, other: string) => other],
    ['not a string', () => 42 as unknown as string],
    // Authentic under this server's seal key and valid JSON, but not a place.
    ['a bare path, not a place', () => sealWithServerKey(REPO)],
    ['a place with an empty path', () => sealWithServerKey({ repoRelative: '' })],
  ])('refuses a token whose sealed path is %s, on every operation', async (_label, tamper) => {
    const { service, accountLinks } = build();
    const { token } = await service.mintToken({ accountId: 'acc-1', reference: REPO });
    const elsewhere = build({ config: { jwtSecret: 'another-secret' } }).service;
    const foreign = payloadOf((await elsewhere.mintToken({ accountId: 'acc-1', reference: REPO })).token);
    const claims = payloadOf(token);
    delete claims.iat;
    delete claims.exp;
    const forged = jwt.sign({ ...claims, seal: tamper(claims.seal as string, foreign.seal as string) }, SIGNING_KEY, {
      expiresIn: 60,
    });
    for (const call of [
      () => service.loadFile(forged),
      () => service.viewerOf(forged),
      () => service.readBytes(forged),
      () => service.acquireLock(forged),
      () => service.heartbeat(forged),
      () => service.cancel(forged),
      () => service.save(forged, 'x'),
      () => service.propose(forged, 'x'),
      () => service.linkAccount(forged, USER.id),
    ]) {
      await expect(call()).rejects.toThrow(EmbedTokenError);
    }
    expect(accountLinks.link).not.toHaveBeenCalled();
  });

  /** A view opened before the upgrade holds a token with the path in the clear; it works until it expires. */
  it('still reads a token minted before the path was sealed, until it expires', async () => {
    const { service, workspaceService, versionControlService } = build();
    const old = jwt.sign({ scope: 'embed', kind: 'user', sub: USER.id, repoRelative: REPO, slug: 'what' }, SIGNING_KEY, {
      expiresIn: 60 * 60,
    });
    expect(await service.loadFile(old)).toMatchObject({ repoRelative: REPO, heading: 'what', content: PAGE });
    await service.save(old, '# new');
    expect(workspaceService.writeFile).toHaveBeenCalledWith(expect.anything(), WS, '# new');
    expect(versionControlService.releaseLock).toHaveBeenCalled();
    const expired = jwt.sign({ scope: 'embed', kind: 'user', sub: USER.id, repoRelative: REPO }, SIGNING_KEY, {
      expiresIn: -10,
    });
    await expect(service.loadFile(expired)).rejects.toThrow(EmbedTokenError);
  });
});

describe('EmbedService: a viewer who may not read hears nothing about the page', () => {
  const CLOSED = 'Secret-Plans/Merger-Target.md';
  const files = {
    [`${KB}/${CLOSED}`]: '# Merger\n',
    [`${KB}/Secret-Plans/chart.png`]: Buffer.from([1]),
  };
  const PARTS = ['Secret-Plans', 'Merger-Target', 'chart'];

  it('refuses raw bytes in one sentence, the same with and without a path, before the path is looked at', async () => {
    const { service, workspaceService, accessControl } = build({ canRead: false, files });
    const { token } = await service.mintForUser({ userId: USER.id, reference: CLOSED });
    const messages: string[] = [];
    // The page; a picture beside it; a path that would otherwise be refused
    // for climbing out; one that names another page.
    for (const path of [undefined, './chart.png', '/Secret-Plans/chart.png', '../../../etc/passwd', './Other.md']) {
      const err: unknown = await service.readBytes(token, path).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(EmbedAccessError);
      messages.push((err as Error).message);
    }
    expect(new Set(messages)).toEqual(new Set(["You don't have access to this page."]));
    for (const part of PARTS) expect(messages[0]).not.toContain(part);
    // The read of the page itself is the only access question asked.
    expect(accessControl.canRead).toHaveBeenCalledTimes(messages.length);
    expect(accessControl.canRead).toHaveBeenCalledWith(expect.anything(), USER.email, CLOSED);
    expect(workspaceService.readFileBinary).not.toHaveBeenCalled();
  });

  it('refuses raw bytes to a viewer who is not linked without naming a path, as before', async () => {
    const { service } = build({ linkedUserId: null, files });
    const { token } = await service.mintToken({ accountId: 'acc-1', reference: CLOSED });
    const err: unknown = await service.readBytes(token, './chart.png').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(EmbedAccessError);
    for (const part of PARTS) expect((err as Error).message).not.toContain(part);
  });

  it('refuses a proposal in a sentence that names no path', async () => {
    const { service, workspaceService } = build({ canRead: false, files });
    const { token } = await service.mintForUser({ userId: USER.id, reference: CLOSED });
    const err: unknown = await service.propose(token, 'x').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(EmbedAccessError);
    expect((err as Error).message).toBe("You don't have access to this page.");
    expect(workspaceService.writeFile).not.toHaveBeenCalled();
  });

  /** Scenarios 1, 2 and 4: by id or by path, unlinked or linked without read, the same answer. */
  it('answers a page embedded by id exactly as one embedded by path', async () => {
    const resolveNodeId = async (id: string) => (id === 'hx-merger-target' ? CLOSED : null);
    const answers: unknown[] = [];
    for (const opts of [{ linkedUserId: null }, { canRead: false }]) {
      const { service } = build({ ...opts, files, resolveNodeId });
      for (const reference of ['hx-merger-target', CLOSED]) {
        const { token } = await service.mintToken({ accountId: 'acc-1', reference });
        const view = await service.loadFile(token);
        expect(view).toEqual(gatedView(opts.linkedUserId !== null));
        answers.push(view);
      }
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[2]).toEqual(answers[3]);
    expect(answers[0]).toEqual({ ...(answers[2] as object), linked: false });
  });

  it('refuses a mint whose id leads to no file by the id as given, never the path it resolved to', async () => {
    const { service } = build({ files, resolveNodeId: async () => 'Secret-Plans/Gone.md' });
    const err: unknown = await service
      .mintToken({ accountId: 'acc-1', reference: 'hx-gone' })
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(EmbedNodeNotFoundError);
    expect((err as Error).message).toBe("No file at the reference 'hx-gone'");
  });

  it('refuses a mint by a path that leads to no file as before, naming the path the caller wrote', async () => {
    const { service } = build({ files });
    await expect(service.mintToken({ accountId: 'acc-1', reference: 'Secret-Plans/Gone.md' })).rejects.toThrow(
      new EmbedNodeNotFoundError(`Secret-Plans/Gone.md doesn't exist`),
    );
  });
});

describe('EmbedService: bytes', () => {
  it('serves the embedded file itself', async () => {
    const { service } = build({ files: { [`${KB}/Shots/x.png`]: Buffer.from([1, 2, 3]) } });
    const { token } = await service.mintForUser({ userId: USER.id, reference: 'Shots/x.png' });
    const { bytes, path } = await service.readBytes(token);
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(path).toBe('Shots/x.png');
  });

  it('serves a picture beside the page, resolved against the page and re-gated', async () => {
    const { service, accessControl } = build({
      files: { [WS]: PAGE, [`${KB}/Data/assets/shot.png`]: Buffer.from([9]) },
    });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    const { path } = await service.readBytes(token, './assets/shot.png');
    expect(path).toBe('Data/assets/shot.png');
    // The token scopes the view to one page, never to one page's PERMISSIONS:
    // the file actually served is checked on its own.
    expect(accessControl.canRead).toHaveBeenCalledWith(expect.anything(), USER.email, 'Data/assets/shot.png');
  });

  /** The form the embed view sends: a renderer names files by workspace path. */
  it('serves a picture named from the repository root', async () => {
    const { service } = build({
      files: { [WS]: PAGE, [`${KB}/Data/assets/shot.png`]: Buffer.from([9]) },
    });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    const { bytes, path } = await service.readBytes(token, '/Data/assets/shot.png');
    expect(path).toBe('Data/assets/shot.png');
    expect([...bytes]).toEqual([9]);
  });

  it('refuses another page beside the embedded one: the token shows one page', async () => {
    const { service, workspaceService } = build({
      files: { [WS]: PAGE, [`${KB}/Data/Other.md`]: '# Other\n', [`${KB}/Other.md`]: '# Root\n' },
    });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.readBytes(token, './Other.md')).rejects.toThrow(EmbedAccessError);
    await expect(service.readBytes(token, '/Other.md')).rejects.toThrow(EmbedAccessError);
    // The page itself, under any spelling, is what the token is for.
    const { path } = await service.readBytes(token, `/${REPO}`);
    expect(path).toBe(REPO);
    // An SVG is text, and the one text format a page draws as a picture.
    const { service: withSvg } = build({ files: { [WS]: PAGE, [`${KB}/Data/d.svg`]: '<svg/>' } });
    const svg = await withSvg.mintForUser({ userId: USER.id, reference: REPO });
    expect((await withSvg.readBytes(svg.token, './d.svg')).path).toBe('Data/d.svg');
    expect(workspaceService.readFileBinary).not.toHaveBeenCalledWith(expect.anything(), `${KB}/Other.md`);
    expect(workspaceService.readFileBinary).not.toHaveBeenCalledWith(expect.anything(), `${KB}/Data/Other.md`);
  });

  it('refuses the outside-the-knowledge-base form the view sends', async () => {
    const { service } = build();
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.readBytes(token, '/..')).rejects.toThrow(EmbedAccessError);
  });

  it('refuses a path that climbs out of the repository', async () => {
    const { service } = build();
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.readBytes(token, '../../../etc/passwd')).rejects.toThrow(EmbedAccessError);
  });

  it('refuses a path the viewer may not read', async () => {
    const { service } = build({ canRead: false });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.readBytes(token)).rejects.toThrow(EmbedAccessError);
  });
});

describe('EmbedService: saving as a writer', () => {
  it('writes to the default branch and releases the lock, which commits', async () => {
    const { service, workspaceService, versionControlService } = build();
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await service.acquireLock(token);
    await service.save(token, 'new text');
    expect(versionControlService.acquireLock).toHaveBeenCalledWith(
      encodeURIComponent(BRANCH),
      BRANCH,
      WS,
      expect.objectContaining({ id: USER.id }),
    );
    expect(workspaceService.writeFile).toHaveBeenCalledWith(encodeURIComponent(BRANCH), WS, 'new text');
    expect(versionControlService.releaseLock).toHaveBeenCalledWith(
      encodeURIComponent(BRANCH),
      BRANCH,
      WS,
      expect.objectContaining({ id: USER.id }),
    );
  });

  it('names the holder when somebody else has the lock', async () => {
    const { service } = build({ acquired: false, holderName: 'Bob' });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    expect(await service.acquireLock(token)).toEqual({ acquired: false, holderName: 'Bob' });
  });

  /**
   * A frame hidden past the lock's TTL can come back to find the file taken.
   * Its Save must not land: written first and refused at the release, the
   * text would sit on disk under the OTHER editor's lock, for their next
   * commit to publish.
   */
  it('writes nothing when the viewer no longer holds the lock', async () => {
    const { service, workspaceService, versionControlService } = build({ acquired: false, holderName: 'Bob' });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.save(token, 'x')).rejects.toThrow(EmbedLockedError);
    await expect(service.save(token, 'x')).rejects.toThrow('Bob');
    expect(workspaceService.writeFile).not.toHaveBeenCalled();
    expect(versionControlService.releaseLock).not.toHaveBeenCalled();
  });

  /**
   * The lock is let go on the SERVER at that moment, not left to the view's
   * cancel or the TTL: a frame that is gone, or a host that never delivers
   * the refusal, would otherwise keep the file shut to the writers who still
   * have access.
   */
  it('refuses to keep a lock alive for a viewer who lost write access, and releases it', async () => {
    const { service, accessControl, versionControlService } = build();
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    accessControl.canWrite.mockResolvedValue(false);
    await expect(service.heartbeat(token)).rejects.toThrow(EmbedAccessError);
    expect(versionControlService.heartbeatLock).not.toHaveBeenCalled();
    expect(versionControlService.releaseLockNoCommit).toHaveBeenCalledWith(
      expect.any(String),
      BRANCH,
      `${KB}/${REPO}`,
      expect.objectContaining({ id: USER.id }),
    );
    expect(versionControlService.releaseLock).not.toHaveBeenCalled();
  });

  it('releases the lock WITHOUT committing when the write fails, and rethrows', async () => {
    const { service, workspaceService, versionControlService } = build();
    workspaceService.writeFile.mockRejectedValueOnce(new Error('disk full'));
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.save(token, 'x')).rejects.toThrow('disk full');
    expect(versionControlService.releaseLockNoCommit).toHaveBeenCalled();
    expect(versionControlService.releaseLock).not.toHaveBeenCalled();
  });

  it('refuses Edit and Save to a viewer without write access', async () => {
    const { service, workspaceService } = build({ canWrite: false });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.acquireLock(token)).rejects.toThrow(EmbedAccessError);
    await expect(service.save(token, 'x')).rejects.toThrow(EmbedAccessError);
    expect(workspaceService.writeFile).not.toHaveBeenCalled();
  });

  it('refuses to save text over bytes that are not text, and says so in the load', async () => {
    // A PNG under a markdown name: the fallback reader is text-editable, but
    // what it answers for these bytes is a refusal, not the file's text.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const { service, workspaceService } = build({ files: { [WS]: png } });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    const view = await service.loadFile(token);
    if (!view.canRead) throw new Error('Expected a readable page');
    expect(view.contentIsText).toBe(false);
    expect(view.canWrite).toBe(false);
    await expect(service.save(token, '# replaced')).rejects.toThrow(EmbedAccessError);
    expect(workspaceService.writeFile).not.toHaveBeenCalled();
  });

  it('refuses to edit as an identity that does not resolve', async () => {
    const { service } = build({ linkedUserId: null });
    const { token } = await service.mintToken({ accountId: 'acc-1', reference: REPO });
    await expect(service.acquireLock(token)).rejects.toThrow(EmbedAccessError);
  });
});

describe('EmbedService: a page of a space kept in a second repository', () => {
  const SECOND = '~second~main';
  const SECOND_WS = encodeURIComponent(SECOND);
  const PAGE_PATH = 'Handbook/Policies/Leave.md';
  // In the second repository the space is its whole tree: the path from its root has no space name.
  const AT = `${KB}/Policies/Leave.md`;
  const handbook = (kb: ReturnType<typeof testKbContext>) => {
    const spaces = [
      secondRepositorySpace(kb, { name: 'Handbook', app: 'knowledge' }),
      secondRepositorySpace(kb, { name: 'Kit', key: 'kit', folder: 'tools' }),
    ];
    // The registry tells the context every repository at once.
    kb.applyRepositories(new Map([['second', 'main'], ['kit', 'main']]));
    return spaces;
  };

  it('reads the page and judges it where its space keeps it, and links its space address', async () => {
    const { service, accessControl, workspaceService } = build({ files: { [AT]: '# Leave\n' }, spaces: handbook });
    const { token } = await service.mintForUser({ userId: USER.id, reference: PAGE_PATH });
    const view = await service.loadFile(token);
    expect(view).toMatchObject({ content: '# Leave\n', branch: SECOND, workspacePath: AT, canRead: true });
    expect(view.appUrl).toBe('https://hexis.example/knowledge/Handbook/Policies/Leave.md');
    expect(accessControl.canRead).toHaveBeenCalledWith(SECOND_WS, USER.email, 'Policies/Leave.md');
    expect(workspaceService.getOrCreateForBranch).toHaveBeenCalledWith(SECOND);
    expect(workspaceService.getOrCreateForBranch).not.toHaveBeenCalledWith(BRANCH);
  });

  it('locks and saves the page on the default branch of its repository', async () => {
    const { service, workspaceService, versionControlService } = build({ files: { [AT]: '# Leave\n' }, spaces: handbook });
    const { token } = await service.mintForUser({ userId: USER.id, reference: PAGE_PATH });
    await service.acquireLock(token);
    expect(versionControlService.acquireLock).toHaveBeenCalledWith(SECOND_WS, SECOND, AT, expect.objectContaining({ id: USER.id }));
    await service.save(token, '# Leave, longer\n');
    expect(workspaceService.writeFile).toHaveBeenCalledWith(SECOND_WS, AT, '# Leave, longer\n');
    expect(versionControlService.releaseLock).toHaveBeenCalledWith(SECOND_WS, SECOND, AT, expect.objectContaining({ id: USER.id }));
  });

  it('proposes on a suggestions branch of that repository, into its default branch', async () => {
    const { service, versionControlService, gitService } = build({ canWrite: false, files: { [AT]: '# Leave\n' }, spaces: handbook });
    const { token } = await service.mintForUser({ userId: USER.id, reference: PAGE_PATH });
    const result = await service.propose(token, 'proposed');
    const branch = '~second~suggestions/alice-u-1/knowledge';
    expect(gitService.remoteBranchExists).toHaveBeenCalledWith(SECOND_WS, branch);
    expect(versionControlService.createBranch).toHaveBeenCalledWith(SECOND_WS, branch, SECOND);
    expect(versionControlService.openChangeRequest).toHaveBeenCalledWith(
      encodeURIComponent(branch),
      expect.objectContaining({ id: USER.id }),
      expect.objectContaining({ sourceBranch: branch, targetBranch: SECOND }),
    );
    expect(result.branch).toBe(branch);
  });

  it('links a page of a Skills & Tools space by that app, a space on a folder by its path inside, and a path in no space to the home', async () => {
    const { service } = build({ spaces: handbook });
    expect(service.appUrlFor('Kit/crm/crm.tool')).toBe('https://hexis.example/skills-and-tools/Kit/crm/crm.tool');
    expect(service.appUrlFor('Kit/a b.md', 'tone')).toMatch(/^https:\/\/hexis\.example\/skills-and-tools\/Kit\/a%20b\.md#/);
    expect(service.appUrlFor('Nowhere/x.md')).toBe('https://hexis.example/');
  });

  it('says a page that is not there in a sentence that names no branch', async () => {
    const { service } = build({ files: {}, spaces: handbook });
    await expect(service.mintForUser({ userId: USER.id, reference: PAGE_PATH })).rejects.toThrow(
      new EmbedNodeNotFoundError(`${PAGE_PATH} doesn't exist`),
    );
  });
});

describe('EmbedService: proposing as a non-writer', () => {
  it('commits to the viewer OWN suggestions branch and opens a change request', async () => {
    const { service, workspaceService, versionControlService } = build({ canWrite: false });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    const result = await service.propose(token, 'proposed text');

    const branch = '~primary~suggestions/alice-u-1/knowledge';
    expect(versionControlService.createBranch).toHaveBeenCalledWith(encodeURIComponent(BRANCH), branch, BRANCH);
    // As the person: on a draft with no checkout the write is their save.
    expect(workspaceService.writeFile).toHaveBeenCalledWith(encodeURIComponent(branch), WS, 'proposed text', { author: expect.objectContaining({ email: USER.email, name: USER.name }) });
    // The write and its commit run inside the workspace service's own
    // per-path turn — the queue every other write surface takes — so two
    // proposals for one file from one person cannot interleave.
    expect(workspaceService.withPathTurn).toHaveBeenCalledWith(encodeURIComponent(branch), WS, expect.any(Function));
    const turn = workspaceService.withPathTurn.mock.invocationCallOrder[0]!;
    expect(workspaceService.writeFile.mock.invocationCallOrder[0]).toBeGreaterThan(turn);
    expect(versionControlService.commitChanges.mock.invocationCallOrder[0]).toBeGreaterThan(turn);
    /**
     * COMMITTED, and committed BEFORE the request is opened.
     *
     * `writeFile` only puts bytes on disk. Without this the branch head never
     * moved, and the request opened against a tree identical to its base:
     * `changedFiles: 0`, `headSha === baseSha`, and a reviewer told "this pull
     * request has no file changes to approve" about a proposal sitting
     * uncommitted on disk. Found on a real boot, not by a stub.
     */
    expect(versionControlService.commitChanges).toHaveBeenCalledWith(
      encodeURIComponent(branch),
      expect.objectContaining({ id: USER.id }),
      expect.stringContaining(REPO),
      // Scoped to this one path: the suggestions branch carries everything
      // this person has proposed, and a bare commit would sweep another
      // in-flight write of theirs in under this message.
      [WS],
    );
    expect(versionControlService.commitChanges.mock.invocationCallOrder[0]).toBeLessThan(
      versionControlService.openChangeRequest.mock.invocationCallOrder[0],
    );
    expect(versionControlService.openChangeRequest).toHaveBeenCalledWith(
      encodeURIComponent(branch),
      expect.objectContaining({ id: USER.id }),
      { sourceBranch: branch, targetBranch: BRANCH, title: 'Changes from Alice. Knowledge' },
    );
    expect(result).toEqual({ branch, number: 42, url: 'https://hexis.example/change-requests/42' });
  });

  it('touches NOTHING on the default branch — no lock, no write there', async () => {
    const { service, workspaceService, versionControlService } = build({ canWrite: false });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await service.propose(token, 'proposed text');
    expect(versionControlService.acquireLock).not.toHaveBeenCalled();
    expect(workspaceService.writeFile).not.toHaveBeenCalledWith(
      encodeURIComponent(BRANCH),
      expect.anything(),
      expect.anything(),
    );
  });

  it('reuses an existing suggestions branch rather than failing on it', async () => {
    const createBranch = vi.fn(async () => {
      throw new Error('a branch named "suggestions/alice-u-1/knowledge" already exists');
    });
    const { service, versionControlService } = build({ canWrite: false, createBranch });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.propose(token, 'x')).resolves.toMatchObject({ number: 42 });
    expect(versionControlService.openChangeRequest).toHaveBeenCalled();
  });

  it('a second proposal finds the branch on origin and does not try to create it again', async () => {
    // Created and pushed by the first proposal, the branch is on origin; a
    // second `createBranch` would fail as a non-fast-forward push, not as
    // "already exists" — so origin is asked first.
    const createBranch = vi.fn(async () => {
      throw new Error('git push failed: ! [rejected] suggestions/alice-u-1/knowledge (non-fast-forward)');
    });
    const { service, versionControlService } = build({ canWrite: false, createBranch, remoteBranchExists: true });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.propose(token, 'again')).resolves.toMatchObject({ number: 42 });
    expect(createBranch).not.toHaveBeenCalled();
    expect(versionControlService.openChangeRequest).toHaveBeenCalled();
  });

  /**
   * The person's one open Knowledge request already covers this branch — which
   * is the state `propose` is trying to reach, not a failure. The refusal
   * names it, so the view points at it.
   */
  it('adopts the request that already covers the branch', async () => {
    const duplicate = Object.assign(new Error('An open change request already exists (#7).'), {
      status: 409,
      payload: { kind: 'duplicate-change-request', existingNumber: 7 },
      existingNumber: 7,
    });
    const openChangeRequest = vi.fn(async () => {
      throw duplicate;
    });
    const { service } = build({ canWrite: false, openChangeRequest });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.propose(token, 'x')).resolves.toMatchObject({
      number: 7,
      url: 'https://hexis.example/change-requests/7',
    });
  });

  it('refuses to propose on a file the viewer may not read', async () => {
    const { service, workspaceService } = build({ canRead: false });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.propose(token, 'x')).rejects.toThrow(EmbedAccessError);
    expect(workspaceService.writeFile).not.toHaveBeenCalled();
  });

  it('refuses to propose text over bytes that are not text, as a save is refused', async () => {
    // The same PNG-under-a-markdown-name the save test uses: a proposal is a
    // commit of text, and must not commit text over bytes a Save refuses.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const { service, workspaceService, versionControlService } = build({
      canWrite: false,
      files: { [WS]: png },
    });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.propose(token, '# replaced')).rejects.toThrow(EmbedAccessError);
    expect(versionControlService.createBranch).not.toHaveBeenCalled();
    expect(workspaceService.writeFile).not.toHaveBeenCalled();
    expect(versionControlService.commitChanges).not.toHaveBeenCalled();
    expect(versionControlService.openChangeRequest).not.toHaveBeenCalled();
  });
});

describe('EmbedService: a switched-off account', () => {
  it('reads, saves and proposes nothing on a token minted for it, and is told why', async () => {
    const { service, workspaceService, versionControlService } = build({ active: false });
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    for (const call of [
      () => service.loadFile(token),
      () => service.readBytes(token),
      () => service.acquireLock(token),
      () => service.save(token, 'x'),
      () => service.propose(token, 'x'),
    ]) {
      // One invocation, both checks on its one rejection.
      const err: unknown = await call().then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(EmbedAccessError);
      expect((err as Error).message).toBe(ACCOUNT_DEACTIVATED_MESSAGE);
    }
    expect(workspaceService.readFileBinary).not.toHaveBeenCalled();
    expect(workspaceService.writeFile).not.toHaveBeenCalled();
    expect(versionControlService.acquireLock).not.toHaveBeenCalled();
    expect(versionControlService.commitChanges).not.toHaveBeenCalled();
  });
});

/**
 * A distribution's own token-authed route beside the embed (a graph for a
 * dashboard) asks who is looking before it serves anything, and must judge
 * the viewer exactly as the embed does.
 */
describe('EmbedService: who is looking through a token', () => {
  it('answers the linked user, their verdicts on the file, and the file', async () => {
    const { service } = build({ canWrite: false });
    const { token } = await service.mintForUser({ userId: USER.id, reference: `${REPO}#intro` });
    expect(await service.viewerOf(token)).toEqual({
      linked: true,
      user: expect.objectContaining({ id: USER.id, email: USER.email }),
      canRead: true,
      canWrite: false,
      repoRelative: REPO,
    });
  });

  it('answers nobody for an unlinked outside account, and refuses a switched-off one as the embed does', async () => {
    const unlinked = build({ linkedUserId: null });
    const outside = await unlinked.service.mintToken({ accountId: 'acc-1', reference: REPO });
    expect(await unlinked.service.viewerOf(outside.token)).toEqual({
      linked: false,
      user: null,
      canRead: false,
      canWrite: false,
      repoRelative: REPO,
    });
    const off = build({ active: false });
    const { token } = await off.service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(off.service.viewerOf(token)).rejects.toThrow(ACCOUNT_DEACTIVATED_MESSAGE);
    await expect(off.service.viewerOf('not-a-token')).rejects.toThrow(EmbedTokenError);
  });
});

describe('EmbedService: a file of the old roles name', () => {
  it('is saved like any other file: its content is not checked', async () => {
    // In a space: a page in none has no repository to be saved in.
    const ROLES = `${KB}/Data/roles.yaml`;
    const { service, workspaceService } = build({ files: { [ROLES]: 'roles:\n  Admin:\n    - a@x.eu\n' } });
    const { token } = await service.mintForUser({ userId: USER.id, reference: 'Data/roles.yaml' });
    await service.save(token, 'roles: [oops');
    expect(workspaceService.writeFile).toHaveBeenCalledWith(encodeURIComponent(BRANCH), ROLES, 'roles: [oops');
  });
});

describe('EmbedService: account links', () => {
  it('links the token account to the signed-in user', async () => {
    const { service, accountLinks } = build();
    const { token } = await service.mintToken({ accountId: 'acc-9', reference: REPO });
    await service.linkAccount(token, 'u-2');
    expect(accountLinks.link).toHaveBeenCalledWith('acc-9', 'u-2');
  });

  it('refuses to re-point a token that already names a Hexis user', async () => {
    const { service, accountLinks } = build();
    const { token } = await service.mintForUser({ userId: USER.id, reference: REPO });
    await expect(service.linkAccount(token, 'u-2')).rejects.toThrow(EmbedAccessError);
    expect(accountLinks.link).not.toHaveBeenCalled();
  });

  it('lists and unlinks a user own links', async () => {
    const { service, accountLinks } = build();
    expect(await service.listLinkedAccounts('u-1')).toEqual([
      { atlassianAccountId: 'acc-1', createdAt: 0 },
    ]);
    expect(await service.unlinkAccount('u-1', 'acc-1')).toBe(true);
    expect(accountLinks.unlink).toHaveBeenCalledWith('u-1', 'acc-1');
  });
});

describe('resolveBeside', () => {
  it.each([
    ['a sibling', 'Data/Thing.md', 'shot.png', 'Data/shot.png'],
    ['a child folder', 'Data/Thing.md', './assets/shot.png', 'Data/assets/shot.png'],
    ['one level up', 'Data/Deep/Thing.md', '../shot.png', 'Data/shot.png'],
    ['a repo-absolute path', 'Data/Thing.md', '/Other/shot.png', 'Other/shot.png'],
    ['a percent-encoded name', 'Data/Thing.md', 'a%20shot.png', 'Data/a shot.png'],
  ])('resolves %s', (_label, from, path, expected) => {
    expect(resolveBeside(from, path)).toBe(expected);
  });

  it.each([
    ['traversal past the root', 'Data/Thing.md', '../../../etc/passwd'],
    ['a control character', 'Data/Thing.md', 'a\nb.png'],
    ['a malformed escape', 'Data/Thing.md', '%zz.png'],
    ['a path that resolves to nothing', 'Thing.md', './'],
  ])('refuses %s', (_label, from, path) => {
    expect(resolveBeside(from, path)).toBeNull();
  });

  /**
   * `./` beside a file in a folder resolves to the FOLDER, which is not a
   * file. Nothing downstream is fooled — the read fails with the same
   * not-found a missing file gives — and it stays inside the repository,
   * which is the property this function is responsible for.
   */
  it('stays inside the repository even when a path names a folder', () => {
    expect(resolveBeside('Data/Deep/Thing.md', './')).toBe('Data/Deep');
    expect(resolveBeside('Data/Deep/Thing.md', '../')).toBe('Data');
  });
});
