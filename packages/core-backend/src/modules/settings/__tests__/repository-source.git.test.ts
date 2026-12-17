import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodeGitRunner } from '../../version-control/index.js';
import { ManagedRepository } from '../managed-repository.js';
import { FORMER_REPOSITORY_SETTINGS, firstRepositoryFactsFrom } from '../repository-source.js';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-managed-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const APP_URL = 'https://github.com/acme/kb.git';
const HOST_URL = 'https://git.example/acme/kb.git';

interface Row {
  name: string;
  settings: Record<string, string>;
  fallback?: { username?: string; token?: string };
  appUrl?: string;
  facts: Record<string, unknown>;
  /** A part of the reason, or null when nothing is ignored. */
  ignored: string | null;
}

/**
 * What a deployment from before repositories had rows was set up with,
 * read once into its first repository's row (`firstRepositoryFactsFrom`).
 * The token is sealed by what it is handed; `sealed(<token>)` here.
 */
const ROWS: Row[] = [
  { name: 'nothing set: a managed row on main', settings: {}, facts: { source: 'managed', url: null, defaultBranch: 'main' }, ignored: null },
  { name: 'only a default branch: managed, on that branch', settings: { defaultBranch: 'trunk' }, facts: { source: 'managed', url: null, defaultBranch: 'trunk' }, ignored: null },
  { name: 'managed named: on the named branch', settings: { gitMode: 'managed', defaultBranch: 'trunk' }, facts: { source: 'managed', url: null, defaultBranch: 'trunk' }, ignored: null },
  { name: 'managed named: on main without a branch', settings: { gitMode: 'managed' }, facts: { source: 'managed', url: null, defaultBranch: 'main' }, ignored: null },
  {
    name: 'managed named beside an address and a token: managed, nothing of them taken',
    settings: { gitMode: 'managed', kbRepoUrl: HOST_URL, gitToken: 'tok-1', defaultBranch: 'main' },
    facts: { source: 'managed', url: null, defaultBranch: 'main' },
    ignored: null,
  },
  {
    name: 'token named, with address, token, username and branch: external, sealed',
    settings: { gitMode: 'token', kbRepoUrl: HOST_URL, gitToken: 'tok-1', gitUsername: 'deploy-bot', defaultBranch: 'trunk' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'trunk', credentialSealed: 'sealed(tok-1)', username: 'deploy-bot' },
    ignored: null,
  },
  {
    name: 'the default username x-access-token, stored: no username in the row',
    settings: { gitMode: 'token', kbRepoUrl: HOST_URL, gitToken: 'tok-1', gitUsername: 'x-access-token', defaultBranch: 'main' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'main', credentialSealed: 'sealed(tok-1)', username: null },
    ignored: null,
  },
  {
    name: 'the default username x-access-token, from the environment: no username in the row',
    settings: { kbRepoUrl: HOST_URL, defaultBranch: 'main' },
    fallback: { token: 'env-tok', username: 'x-access-token' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'main', credentialSealed: 'sealed(env-tok)', username: null },
    ignored: null,
  },
  {
    name: 'a username with spaces around it: kept, trimmed',
    settings: { kbRepoUrl: HOST_URL, gitToken: 'tok-1', gitUsername: '  oauth2 ', defaultBranch: 'main' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'main', credentialSealed: 'sealed(tok-1)', username: 'oauth2' },
    ignored: null,
  },
  {
    name: 'a username of spaces only: no username in the row',
    settings: { kbRepoUrl: HOST_URL, gitToken: 'tok-1', gitUsername: '   ', defaultBranch: 'main' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'main', credentialSealed: 'sealed(tok-1)', username: null },
    ignored: null,
  },
  {
    name: 'no mode, an address and a token: inferred token',
    settings: { kbRepoUrl: HOST_URL, gitToken: 'tok-1', defaultBranch: 'main' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'main', credentialSealed: 'sealed(tok-1)', username: null },
    ignored: null,
  },
  {
    name: 'no mode, an address only: inferred token, external without a token',
    settings: { kbRepoUrl: HOST_URL, defaultBranch: 'main' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'main', credentialSealed: null, username: null },
    ignored: null,
  },
  {
    name: 'a mode it does not know: inferred from what is set',
    settings: { gitMode: 'svn', kbRepoUrl: HOST_URL, gitToken: 'tok-1', defaultBranch: 'main' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'main', credentialSealed: 'sealed(tok-1)' },
    ignored: null,
  },
  {
    name: 'the token from the environment (GIT_TOKEN, GITHUB_TOKEN, GH_TOKEN) and its username',
    settings: { kbRepoUrl: HOST_URL, defaultBranch: 'main' },
    fallback: { token: 'env-tok', username: 'env-user' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'main', credentialSealed: 'sealed(env-tok)', username: 'env-user' },
    ignored: null,
  },
  {
    name: 'a stored token and username win over the environment fallback',
    settings: { kbRepoUrl: HOST_URL, gitToken: 'tok-1', gitUsername: 'deploy-bot', defaultBranch: 'main' },
    fallback: { token: 'env-tok', username: 'env-user' },
    facts: { source: 'external', url: HOST_URL, defaultBranch: 'main', credentialSealed: 'sealed(tok-1)', username: 'deploy-bot' },
    ignored: null,
  },
  {
    name: 'only an environment token, no address: managed on main, said why',
    settings: {},
    fallback: { token: 'env-tok' },
    facts: { source: 'managed', url: null, defaultBranch: 'main' },
    ignored: 'without an address',
  },
  {
    name: 'token without an address: managed on main, said why',
    settings: { gitMode: 'token', gitToken: 'tok-1', defaultBranch: 'trunk' },
    facts: { source: 'managed', url: null, defaultBranch: 'main' },
    ignored: 'without an address',
  },
  {
    name: 'token with an address but no default branch: managed on main, said why',
    settings: { gitMode: 'token', kbRepoUrl: HOST_URL, gitToken: 'tok-1' },
    facts: { source: 'managed', url: null, defaultBranch: 'main' },
    ignored: 'without a default branch',
  },
  {
    name: 'github-app with the app repository and a branch: external, no token',
    settings: { gitMode: 'github-app', defaultBranch: 'main' },
    appUrl: APP_URL,
    facts: { source: 'external', url: APP_URL, defaultBranch: 'main' },
    ignored: null,
  },
  {
    name: 'github-app takes no token even when one is set',
    settings: { gitMode: 'github-app', gitToken: 'tok-1', kbRepoUrl: HOST_URL, defaultBranch: 'main' },
    fallback: { token: 'env-tok', username: 'env-user' },
    appUrl: APP_URL,
    facts: { source: 'external', url: APP_URL, defaultBranch: 'main' },
    ignored: null,
  },
  {
    name: 'github-app with no repository chosen: managed on main, said why',
    settings: { gitMode: 'github-app', defaultBranch: 'main' },
    appUrl: '',
    facts: { source: 'managed', url: null, defaultBranch: 'main' },
    ignored: 'without an address',
  },
  {
    name: 'github-app without a default branch: managed on main, said why',
    settings: { gitMode: 'github-app' },
    appUrl: APP_URL,
    facts: { source: 'managed', url: null, defaultBranch: 'main' },
    ignored: 'without a default branch',
  },
];

describe('firstRepositoryFactsFrom: what a deployment from before rows was set up with', () => {
  it.each(ROWS)('$name', (row) => {
    const read = (key: string) => row.settings[key] ?? '';
    const { facts, ignored } = firstRepositoryFactsFrom({
      read,
      fallback: row.fallback,
      githubAppUrl: () => row.appUrl ?? '',
      seal: (token) => `sealed(${token})`,
    });
    expect(facts).toMatchObject(row.facts);
    if (row.facts.source === 'managed' || row.settings.gitMode === 'github-app') {
      expect(facts.credentialSealed ?? null).toBeNull();
    }
    if (row.ignored === null) expect(ignored).toBeNull();
    else {
      expect(ignored).toContain(row.ignored);
      expect(ignored).toContain(row.settings.gitMode === 'github-app' ? 'github-app' : 'token');
    }
  });

  it('seals the token and never puts it in the facts as it was given', () => {
    const { facts } = firstRepositoryFactsFrom({
      read: (key) => ({ kbRepoUrl: HOST_URL, gitToken: 'plain-token', defaultBranch: 'main' })[key] ?? '',
      githubAppUrl: () => '',
      seal: (token) => Buffer.from(token).toString('base64'),
    });
    expect(facts.credentialSealed).toBe(Buffer.from('plain-token').toString('base64'));
    expect(JSON.stringify(facts)).not.toContain('plain-token');
  });

  it('reads the github-app address only in the github-app way', () => {
    const asked: string[] = [];
    const read = (key: string) => ({ gitMode: 'token', kbRepoUrl: HOST_URL, defaultBranch: 'main' })[key] ?? '';
    firstRepositoryFactsFrom({ read, githubAppUrl: () => (asked.push('app'), APP_URL), seal: (t) => t });
    expect(asked).toEqual([]);
  });

  it('names the six former settings, githubRepository among them (d23935d8d)', () => {
    expect([...FORMER_REPOSITORY_SETTINGS].sort()).toEqual(['defaultBranch', 'gitMode', 'gitToken', 'gitUsername', 'githubRepository', 'kbRepoUrl']);
  });
});

describe('ManagedRepository', () => {
  const runner = new NodeGitRunner(30_000);
  const git = async (cwd: string, ...args: string[]) => (await runner.run(cwd, args)).stdout.trim();

  it('is created empty, bare, on the branch it is given', async () => {
    const managed = new ManagedRepository(path.join(root, 'managed-repository'));
    expect(await managed.exists()).toBe(false);
    await managed.ensure(runner, 'trunk');
    expect(await managed.exists()).toBe(true);
    expect(await git(managed.path, 'rev-parse', '--is-bare-repository')).toBe('true');
    expect(await git(managed.path, 'symbolic-ref', 'HEAD')).toBe('refs/heads/trunk');
    expect(await git(managed.path, 'for-each-ref')).toBe('');
  });

  it('is cloned from, pushed to and fetched from like any remote', async () => {
    const managed = new ManagedRepository(path.join(root, 'managed-repository'));
    await managed.ensure(runner);
    const one = path.join(root, 'one');
    await fs.mkdir(one);
    await git(one, 'init', '--initial-branch=main');
    await fs.writeFile(path.join(one, 'README.md'), 'hello\n');
    await git(one, 'add', '.');
    await git(one, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-m', 'first');
    await git(one, 'push', managed.path, 'main');

    const two = path.join(root, 'two');
    await git(root, 'clone', '-b', 'main', managed.path, two);
    // Whatever this machine's git makes of line endings on checkout.
    expect((await fs.readFile(path.join(two, 'README.md'), 'utf8')).replace(/\r\n/g, '\n')).toBe('hello\n');
    expect(await git(two, 'config', '--get', 'remote.origin.url')).toBe(managed.path);
  });

  it('is left exactly as it is when it already exists', async () => {
    const managed = new ManagedRepository(path.join(root, 'managed-repository'));
    await managed.ensure(runner);
    const work = path.join(root, 'work');
    await fs.mkdir(work);
    await git(work, 'init', '--initial-branch=main');
    await fs.writeFile(path.join(work, 'a.md'), 'a\n');
    await git(work, 'add', '.');
    await git(work, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-m', 'first');
    await git(work, 'push', managed.path, 'main');
    const before = await git(managed.path, 'for-each-ref');

    await managed.ensure(runner, 'another-branch');
    expect(await git(managed.path, 'for-each-ref')).toBe(before);
    expect(await git(managed.path, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
  });

  it('refuses a folder that holds something that is not a repository', async () => {
    const managed = new ManagedRepository(path.join(root, 'managed-repository'));
    await fs.mkdir(managed.path, { recursive: true });
    await fs.writeFile(path.join(managed.path, 'somebody.txt'), 'theirs');
    await expect(managed.ensure(runner)).rejects.toThrow(/is not a git repository/);
    expect(await fs.readFile(path.join(managed.path, 'somebody.txt'), 'utf8')).toBe('theirs');
  });
});
