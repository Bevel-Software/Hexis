import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';
import type { AuthUser } from '@bevel-software/platform-shared';

import { MarketplaceRepoService, type MarketplaceCompiler } from '../marketplace-repo.service.js';
import { createMarketplaceGitRoutes } from '../git-http.routes.js';
import { MarketplaceDeliveryService } from '../marketplace-delivery.service.js';
import { NodeGitRunner } from '../../version-control/index.js';
import type { VirtualTree } from '../../plugins/index.js';

const execFileAsync = promisify(execFile);
// No credential helper and no prompt: a 401 must FAIL the command, not open
// the OS credential manager (which would hang the test on Windows). No
// autocrlf either, so the bytes the server sent are the bytes we read back.
const git = (args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) =>
  execFileAsync('git', ['-c', 'credential.helper=', '-c', 'core.autocrlf=false', ...args], {
    cwd: opts.cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', ...opts.env },
  });

/**
 * The marketplace as a git remote, driven the way a client drives it: real
 * `git clone` and `git pull` over HTTP against the express router, with a
 * stub compiler standing in for the knowledge base. What is under test is
 * the namespace isolation, the fast-forward contract, the auth, the read-only
 * guarantee, and the metadata-first delivery surface, not the compiler.
 */

/** The index file the compiler emits at the tree root, and the delivery surface reads back. */
const INDEX_FILE = 'marketplace-index.json';

/**
 * The folder digest, recomputed here from the contract and not from the
 * implementation under test: over every file under `folder`, keyed by its
 * path relative to `folder`, sorted by plain string order, hashed as
 * `<relative path>\0<sha256 hex of the bytes>\n`, prefixed `sha256:`.
 */
function digestOf(files: Record<string, string>, folder: string): string {
  const prefix = `${folder}/`;
  const hash = createHash('sha256');
  for (const [rel, bytes] of Object.entries(files)
    .filter(([p]) => p.startsWith(prefix))
    .map(([p, b]) => [p.slice(prefix.length), b] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    hash.update(`${rel}\0${createHash('sha256').update(Buffer.from(bytes)).digest('hex')}\n`, 'utf-8');
  }
  return `sha256:${hash.digest('hex')}`;
}

const users: Record<string, AuthUser> = {
  'bevel_alice': { id: 'user-alice', email: 'alice@x.io', name: 'Alice' } as AuthUser,
  'bevel_bob': { id: 'user-bob', email: 'bob@x.io', name: 'Bob' } as AuthUser,
  // A key Alice made as a bot: it acts as the bot, never as Alice.
  'bevel_alice_as_bot': { id: 'user-alice', email: 'alice@x.io', name: 'Alice' } as AuthUser,
};

function tree(files: Record<string, string>, sourceCommit: string): VirtualTree & { sourceCommit: string } {
  const map = new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]));
  // The index the real compiler emits for this tree: one entry when the tree
  // carries the one plugin, so the delivery surface has a membership to
  // resolve against and digests to serve against. One skill entry per skill
  // folder the tree carries, named exactly as the folder is (a name may carry
  // glob metacharacters; see the delivery test below). The digests are
  // computed by the helper above, an independent spelling of the wire contract.
  const skillNames = [...map.keys()]
    .map((p) => p.split('/'))
    .filter((s) => s.length === 5 && s[0] === 'plugins' && s[1] === 'gtm' && s[2] === 'skills' && s[4] === 'SKILL.md')
    .map((s) => s[3]!)
    .sort();
  const plugin = map.has('plugins/gtm/.claude-plugin/plugin.json')
    ? [
        {
          name: 'gtm',
          description: 'Go to market',
          digest: digestOf(files, 'plugins/gtm'),
          extras: [],
          skills: skillNames.map((name) => ({
            name,
            description: 'Ship it.',
            digest: digestOf(files, `plugins/gtm/skills/${name}`),
          })),
          mcpServers: {},
        },
      ]
    : [];
  map.set(INDEX_FILE, Buffer.from(`${JSON.stringify({ version: 1, name: 'acme', plugins: plugin }, null, 2)}\n`));
  return {
    files: map,
    warnings: [],
    plugins: plugin.map((p) => p.name),
    sourceCommit,
  };
}

describe('marketplace git endpoint', () => {
  let root: string;
  let repo: MarketplaceRepoService;
  let server: http.Server;
  let base: string;
  /** What the "knowledge base" currently is, per user. */
  let source = 'aaa111';
  let trees: Record<string, Record<string, string>>;
  let compiles = 0;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-mp-'));
    source = 'aaa111';
    compiles = 0;
    trees = {
      // The plugin manifest is the index gate: without it the compiler leaves
      // the folder out of the index and every delivery assertion here is
      // vacuous.
      'alice@x.io': {
        'README.md': 'alice v1\n',
        'plugins/gtm/.claude-plugin/plugin.json': '{"name":"gtm","description":"Go to market"}\n',
        'plugins/gtm/skills/deploy/SKILL.md': '---\n---\nship\n',
      },
      'bob@x.io': { 'README.md': 'bob v1\n' },
    };
    const compiler: MarketplaceCompiler = {
      sourceCommit: async () => source,
      compileFor: async ({ userEmail }) => {
        compiles++;
        return tree(trees[userEmail] ?? {}, source);
      },
    };
    repo = new MarketplaceRepoService(path.join(root, 'data', 'marketplace.git'), compiler, new NodeGitRunner());
    const app = express();
    app.use(
      '/git',
      createMarketplaceGitRoutes({
        repo,
        delivery: new MarketplaceDeliveryService(repo, new NodeGitRunner(), repo.repoDir),
        keys: {
          looksLikeExternalApiKey: (t) => t.startsWith('bevel_'),
          verifyAndLoadToken: async (t) =>
            users[t]
              ? { tokenId: `tok-${t}`, user: users[t], botUserId: t === 'bevel_alice_as_bot' ? 'user-ops-bot' : null, agentPath: null }
              : null,
        },
        mountPath: '/git',
      }),
    );
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address() as { port: number };
    base = `http://127.0.0.1:${port}/git/marketplace.git`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  });

  const withKey = (key: string) => base.replace('http://', `http://key:${key}@`);
  const clone = async (key: string, dir: string) => git(['clone', '--quiet', withKey(key), dir]);
  const read = (dir: string, rel: string) => fs.readFile(path.join(dir, rel), 'utf-8');

  it('clones each caller their own tree, and nothing of anyone else\'s', async () => {
    const a = path.join(root, 'alice');
    const b = path.join(root, 'bob');
    await clone('bevel_alice', a);
    await clone('bevel_bob', b);
    expect(await read(a, 'README.md')).toBe('alice v1\n');
    expect(await read(a, 'plugins/gtm/skills/deploy/SKILL.md')).toContain('ship');
    expect(await read(b, 'README.md')).toBe('bob v1\n');
    await expect(read(b, 'plugins/gtm/skills/deploy/SKILL.md')).rejects.toThrow();
    // One object store underneath: both namespaces live in the same bare repo.
    const { stdout } = await git(['-C', repo.repoDir, 'for-each-ref', '--format=%(refname)', 'refs/namespaces/']);
    // Each namespace carries a HEAD symref beside its branch; the branches are the point.
    expect(stdout.split('\n').filter((r) => r.endsWith('/refs/heads/main')).sort()).toEqual([
      'refs/namespaces/u-user-alice/refs/heads/main',
      'refs/namespaces/u-user-bob/refs/heads/main',
    ]);
  });

  it('pulls fast-forward after the knowledge base moves, and does not recompile when it has not', async () => {
    const a = path.join(root, 'alice');
    await clone('bevel_alice', a);
    const first = (await git(['-C', a, 'rev-parse', 'HEAD'])).stdout.trim();

    // Same source: a pull is a no-op with the same head.
    expect((await repo.ensureCompiled({ id: 'user-alice', email: 'alice@x.io' })).compiled).toBe(false);
    await git(['-C', a, 'pull', '--quiet', '--ff-only']);
    expect((await git(['-C', a, 'rev-parse', 'HEAD'])).stdout.trim()).toBe(first);

    // The KB moves and access is withdrawn from the skill: one new commit,
    // the file is gone, and the pull is still a fast-forward.
    source = 'bbb222';
    trees['alice@x.io'] = { 'README.md': 'alice v2\n' };
    await git(['-C', a, 'pull', '--quiet', '--ff-only']);
    expect(await read(a, 'README.md')).toBe('alice v2\n');
    await expect(read(a, 'plugins/gtm/skills/deploy/SKILL.md')).rejects.toThrow();
    const log = (await git(['-C', a, 'log', '--format=%s'])).stdout.trim().split('\n');
    expect(log).toEqual(['Compile marketplace from bbb222', 'Compile marketplace from aaa111']);
  });

  it('restores a namespace HEAD lost between the branch update and the symref — on the unchanged path', async () => {
    await repo.ensureCompiled({ id: 'user-alice', email: 'alice@x.io' });
    const head = 'refs/namespaces/u-user-alice/HEAD';
    await git(['-C', repo.repoDir, 'symbolic-ref', '--delete', head]);
    await expect(git(['-C', repo.repoDir, 'symbolic-ref', head])).rejects.toThrow();
    // Same source, same tree: nothing to compile — and still a served namespace.
    expect((await repo.ensureCompiled({ id: 'user-alice', email: 'alice@x.io' })).compiled).toBe(false);
    expect((await git(['-C', repo.repoDir, 'symbolic-ref', head])).stdout.trim()).toBe(
      'refs/namespaces/u-user-alice/refs/heads/main',
    );
    const a = path.join(root, 'alice-again');
    await clone('bevel_alice', a);
    expect(await read(a, 'README.md')).toBe('alice v1\n');
  });

  it('a moved source with an identical tree writes no new commit', async () => {
    const a = path.join(root, 'alice');
    await clone('bevel_alice', a);
    source = 'ccc333';
    const r = await repo.ensureCompiled({ id: 'user-alice', email: 'alice@x.io' });
    expect(r.compiled).toBe(false);
    await git(['-C', a, 'pull', '--quiet', '--ff-only']);
    expect((await git(['-C', a, 'log', '--format=%s'])).stdout.trim().split('\n')).toHaveLength(1);
  });

  it('refuses a missing or unknown key with a Basic challenge, and refuses pushes', { timeout: 60_000 }, async () => {
    await expect(git(['clone', '--quiet', base, path.join(root, 'anon')])).rejects.toThrow();
    await expect(git(['clone', '--quiet', withKey('bevel_nobody'), path.join(root, 'bad')])).rejects.toThrow();
    const res = await fetch(`${base}/info/refs?service=git-upload-pack`);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('Basic');

    const a = path.join(root, 'alice');
    await clone('bevel_alice', a);
    await fs.writeFile(path.join(a, 'evil.md'), 'no');
    await git(['-C', a, 'add', 'evil.md']);
    await git(['-C', a, 'commit', '--quiet', '-m', 'push attempt'], {
      env: { GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' },
    });
    await expect(git(['-C', a, 'push', '--quiet', 'origin', 'HEAD:main'])).rejects.toThrow();
    const push = await fetch(`${base}/info/refs?service=git-receive-pack`, {
      headers: { authorization: `Basic ${Buffer.from('key:bevel_alice').toString('base64')}` },
    });
    expect(push.status).toBe(403);
  });

  it('refuses a key made as a bot rather than serve it the tree of the person who made it', async () => {
    const res = await fetch(`${base}/info/refs?service=git-upload-pack`, {
      headers: { authorization: `Basic ${Buffer.from('key:bevel_alice_as_bot').toString('base64')}` },
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/made as a bot/);
  });

  it('serves the smart protocol only: every other path under the repository is refused, before authentication', async () => {
    for (const rest of ['/HEAD', '/info/refs', '/objects/pack/pack-abc123.pack']) {
      // No credentials: there is nothing to authenticate FOR, so this is a
      // 404 and not a challenge.
      const anon = await fetch(`${base}${rest}`);
      expect(anon.status, rest).toBe(404);
      // And with valid credentials nothing appears either.
      const keyed = await fetch(`${base}${rest}`, {
        headers: { authorization: `Basic ${Buffer.from('key:bevel_alice').toString('base64')}` },
      });
      expect(keyed.status, rest).toBe(404);
    }
  });

  it('stages the compiled bytes as they are: no ignore rule, EOL rule or filter of a shipped file touches them', async () => {
    // First compile initialises the bare repository; the host default is set
    // before the tree under test is compiled.
    await repo.ensureCompiled({ id: 'user-alice', email: 'alice@x.io' });
    await git(['-C', repo.repoDir, 'config', 'core.autocrlf', 'true']);
    source = 'ddd444';
    trees['alice@x.io'] = {
      'README.md': 'alice v1\n',
      'plugins/gtm/.claude-plugin/plugin.json': '{"name":"gtm"}\n',
      // A plugin that ships its own attributes rule and CRLF content: the
      // tree the compiler returns is the tree the client must get.
      'plugins/gtm/.gitattributes': '* text=auto\n',
      'plugins/gtm/skills/deploy/SKILL.md': '---\n---\nship\r\nwith crlf\r\n',
    };
    const { sha } = await repo.headFor({ id: 'user-alice', email: 'alice@x.io' });
    const blob = (await git(['-C', repo.repoDir, 'cat-file', 'blob', `${sha}:plugins/gtm/skills/deploy/SKILL.md`])).stdout;
    expect(blob).toBe('---\n---\nship\r\nwith crlf\r\n');
  });

  it('refuses to stage a path with a line break: the staging plumbing names files one per line', async () => {
    trees['alice@x.io'] = {
      'README.md': 'x\n',
      'plugins/gtm/.claude-plugin/plugin.json': '{}\n',
      'plugins/gtm/bad\nname.txt': 'x',
    };
    await expect(repo.ensureCompiled({ id: 'user-alice', email: 'alice@x.io' })).rejects.toThrow(/line break/);
  });

  it('a sidecar from a build without the index cannot be trusted: one recompile, then the tagged format', async () => {
    await repo.ensureCompiled({ id: 'user-alice', email: 'alice@x.io' });
    expect(compiles).toBe(1);
    const sidecar = path.join(repo.repoDir, 'hexis-namespaces', 'u-user-alice.json');
    // The previous build's sidecar: a bare source commit, no format tag.
    await fs.writeFile(sidecar, source);
    // Same source, untagged sidecar: the compiled tree may carry something
    // git does not have yet, so the namespace is recompiled once.
    await repo.ensureCompiled({ id: 'user-alice', email: 'alice@x.io' });
    expect(compiles).toBe(2);
    expect(await fs.readFile(sidecar, 'utf-8')).toBe(`index1 ${source}`);
    // And the tagged sidecar is trusted again: no further recompile.
    await repo.ensureCompiled({ id: 'user-alice', email: 'alice@x.io' });
    expect(compiles).toBe(2);
  });

  describe('marketplace delivery (index and content)', () => {
    const keyHeaders = { authorization: `Basic ${Buffer.from('key:bevel_alice').toString('base64')}` };
    const botHeaders = { authorization: `Basic ${Buffer.from('key:bevel_alice_as_bot').toString('base64')}` };
    const getIndex = (headers: Record<string, string> = keyHeaders) => fetch(`${base}/hexis/v1/index`, { headers });
    /** The caller's head: the commit every served folder belongs to. */
    const headOf = async () => (await repo.headFor({ id: 'user-alice', email: 'alice@x.io' })).sha;
    const content = (path: string, commit: string, headers: Record<string, string> = keyHeaders) =>
      fetch(`${base}/hexis/v1/content?${new URLSearchParams({ path, commit })}`, { headers });

    it('serves the index with the caller\'s head and audience hash', async () => {
      const res = await getIndex();
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('content-type')).toMatch(/^application\/json/);
      const body = (await res.json()) as {
        version: number;
        commit: string;
        audience: string;
        name: string;
        plugins: { name: string }[];
      };
      const { sha } = await repo.headFor({ id: 'user-alice', email: 'alice@x.io' });
      expect(body.version).toBe(1);
      expect(body.commit).toBe(sha);
      expect(body.audience).toBe(createHash('sha256').update('user-alice').digest('hex'));
      expect(body.name).toBe('acme');
      expect(body.plugins.map((p) => p.name)).toContain('gtm');
    });

    it('answers two callers with two audiences, as two identities must', async () => {
      const bob = { authorization: `Basic ${Buffer.from('key:bevel_bob').toString('base64')}` };
      const a = (await (await getIndex()).json()) as { audience: string };
      const b = (await (await getIndex(bob)).json()) as { audience: string };
      expect(b.audience).not.toBe(a.audience);
      expect(b.audience).toBe(createHash('sha256').update('user-bob').digest('hex'));
    });

    it('serves an indexed plugin folder whose digest matches the index and the served bytes', async () => {
      const idx = (await (await getIndex()).json()) as { plugins: { name: string; digest: string }[] };
      const res = await content('plugins/gtm', await headOf());
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        path: string;
        digest: string;
        files: { path: string; content: string }[];
      };
      expect(body.path).toBe('plugins/gtm');
      expect(body.files.map((f) => f.path)).toContain('skills/deploy/SKILL.md');
      // The bytes survive the whole stack: git, base64, JSON.
      const skill = body.files.find((f) => f.path === 'skills/deploy/SKILL.md');
      expect(Buffer.from(skill!.content, 'base64').toString('utf-8')).toBe('---\n---\nship\n');
      // The digest over the served files, recomputed from the contract.
      const hash = createHash('sha256');
      for (const f of [...body.files].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))) {
        hash.update(`${f.path}\0${createHash('sha256').update(Buffer.from(f.content, 'base64')).digest('hex')}\n`, 'utf-8');
      }
      expect(body.digest).toBe(`sha256:${hash.digest('hex')}`);
      // And it is the digest the index carries for the same folder.
      expect(body.digest).toBe(idx.plugins.find((p) => p.name === 'gtm')!.digest);
    });

    it('serves an indexed skill folder only', async () => {
      const res = await content('plugins/gtm/skills/deploy', await headOf());
      expect(res.status).toBe(200);
      const body = (await res.json()) as { files: { path: string }[] };
      expect(body.files.map((f) => f.path)).toEqual(['SKILL.md']);
    });

    it('serves a folder only when the index names it exactly; the shape alone is not enough', async () => {
      const head = await headOf();
      expect((await content('skills/deploy', head)).status).toBe(404);
      expect((await content('plugins/nobody', head)).status).toBe(404);
      expect((await content('plugins/gtm/skills/nobody', head)).status).toBe(404);
      expect((await content('plugins/gtm/extra', head)).status).toBe(404);
    });

    it('answers 400 for a traversal, absolute, backslash or control-character path', async () => {
      const head = await headOf();
      for (const p of ['plugins/../gtm', '/etc/passwd', 'plugins\\gtm', 'plugins/gt\u0001m', 'plugins/.', '']) {
        expect((await content(p, head)).status, p).toBe(400);
      }
    });

    it('requires a valid snapshot: a missing or malformed commit is a 400, never a resolution', async () => {
      expect((await fetch(`${base}/hexis/v1/content?path=plugins/gtm`, { headers: keyHeaders })).status).toBe(400);
      expect((await fetch(`${base}/hexis/v1/content?path=a&path=b&commit=${await headOf()}`, { headers: keyHeaders })).status).toBe(400);
      for (const bad of ['main', 'refs/heads/main', '0'.repeat(39), '0'.repeat(41), 'A'.repeat(40)]) {
        expect((await content('plugins/gtm', bad)).status, bad).toBe(400);
      }
    });

    it('answers 409 when the supplied commit differs from the current head, and serves on equality', async () => {
      expect((await content('plugins/gtm', '0'.repeat(40))).status).toBe(409);
      expect((await content('plugins/gtm', await headOf())).status).toBe(200);
    });

    it('serves a skill folder named with glob metacharacters as exactly that folder', async () => {
      // A skill NAME may carry `*`, `?` or `[` (the compiler and the index
      // only refuse separators and dot segments), and the request names the
      // folder by that name. Whatever the running git does with plain path
      // arguments, the served folder must be the one literal folder: a git
      // that expanded the name as a pathspec would ride the sibling `deploy`
      // folder along, and the digest would cover the wrong file set.
      source = 'eee555';
      trees['alice@x.io'] = {
        'README.md': 'alice v1\n',
        'plugins/gtm/.claude-plugin/plugin.json': '{"name":"gtm","description":"Go to market"}\n',
        'plugins/gtm/skills/deploy*/SKILL.md': '---\n---\nstar\n',
        'plugins/gtm/skills/deploy/SKILL.md': '---\n---\nplain\n',
      };
      const idx = (await (await getIndex()).json()) as {
        plugins: { name: string; skills: { name: string; digest: string }[] }[];
      };
      const indexed = idx.plugins.find((p) => p.name === 'gtm')!.skills.find((s) => s.name === 'deploy*')!;
      const res = await content('plugins/gtm/skills/deploy*', await headOf());
      expect(res.status).toBe(200);
      const body = (await res.json()) as { digest: string; files: { path: string; content: string }[] };
      expect(body.files.map((f) => f.path)).toEqual(['SKILL.md']);
      expect(Buffer.from(body.files[0]!.content, 'base64').toString('utf-8')).toBe('---\n---\nstar\n');
      // The digest over the served bytes, recomputed from the contract, is
      // the digest the index carries for this skill folder.
      const hash = createHash('sha256');
      hash.update(
        `SKILL.md\0${createHash('sha256').update(Buffer.from(body.files[0]!.content, 'base64')).digest('hex')}\n`,
        'utf-8',
      );
      expect(body.digest).toBe(`sha256:${hash.digest('hex')}`);
      expect(body.digest).toBe(indexed.digest);
    });

    it('challenges without credentials with the Basic header, in JSON', async () => {
      const res = await fetch(`${base}/hexis/v1/index`);
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Basic realm="hexis-marketplace"');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    });

    it('refuses a key made as a bot in JSON, as every marketplace surface must', async () => {
      const res = await getIndex(botHeaders);
      expect(res.status).toBe(403);
      expect(res.headers.get('content-type')).toMatch(/^application\/json/);
      expect(((await res.json()) as { error: string }).error).toMatch(/made as a bot/);
    });
  });
});
