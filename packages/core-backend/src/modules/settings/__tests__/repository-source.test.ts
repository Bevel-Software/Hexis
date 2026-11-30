import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodeGitRunner } from '../../version-control/index.js';
import { ManagedRepository, MANAGED_REPOSITORY_DIR } from '../managed-repository.js';
import { RepositorySource, type GitHubAppRepository, type ModeRevision } from '../repository-source.js';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-managed-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const reading = (values: Record<string, string>) => (key: string) => values[key] ?? '';

function source(
  values: Record<string, string>,
  extra: {
    fallbackToken?: string;
    githubApp?: GitHubAppRepository;
    now?: () => number;
    workerId?: string;
    settingsReadAt?: number;
  } = {},
) {
  const managed = new ManagedRepository(path.join(root, 'managed-repository'));
  return {
    managed,
    source: new RepositorySource({
      read: reading(values),
      fallback: { username: 'x-access-token', token: extra.fallbackToken ?? '' },
      managed,
      ...(extra.githubApp ? { githubApp: extra.githubApp } : {}),
      ...(extra.now ? { now: extra.now } : {}),
      ...(extra.workerId === undefined ? {} : { workerId: extra.workerId }),
      ...(extra.settingsReadAt === undefined ? {} : { settingsReadAt: extra.settingsReadAt }),
    }),
  };
}

const HOSTED = { kbRepoUrl: 'https://git.example.com/acme/kb.git', gitToken: 'the-token', gitUsername: 'oauth2' };

describe('RepositorySource: which way a deployment has its repository', () => {
  it('has none while nothing is configured', () => {
    const { source: s } = source({});
    expect(s.mode()).toBeNull();
    expect(s.url()).toBe('');
    expect(s.answered()).toBe(false);
    expect(s.credentials.token()).toBeNull();
  });

  it('reads a deployment configured before there was a choice as what it has: an address and a token', () => {
    const { source: s } = source(HOSTED);
    expect(s.mode()).toBe('token');
    expect(s.url()).toBe(HOSTED.kbRepoUrl);
    expect(s.credentials.token()).toBe('the-token');
    expect(s.credentials.username()).toBe('oauth2');
    expect(s.answered()).toBe(true);
  });

  it('reads a token the environment spells the old way', () => {
    const { source: s } = source({ kbRepoUrl: HOSTED.kbRepoUrl }, { fallbackToken: 'from-GITHUB_TOKEN' });
    expect(s.mode()).toBe('token');
    expect(s.credentials.token()).toBe('from-GITHUB_TOKEN');
    expect(s.answered()).toBe(true);
  });

  it('is not answered by half of an address and a token', () => {
    expect(source({ kbRepoUrl: HOSTED.kbRepoUrl }).source.answered()).toBe(false);
    expect(source({ gitToken: 'the-token' }).source.answered()).toBe(false);
  });

  it('ignores a mode it does not know, and reads what is configured', () => {
    expect(source({ ...HOSTED, gitMode: 'carrier-pigeon' }).source.mode()).toBe('token');
  });

  it('answers for the values a save would put in effect, without the save', () => {
    const { source: s, managed } = source(HOSTED);
    const after = reading({ ...HOSTED, gitMode: 'managed' });
    expect(s.mode(after)).toBe('managed');
    expect(s.url(after)).toBe(managed.path);
    // What is in effect has not moved.
    expect(s.mode()).toBe('token');
  });
});

/**
 * Each server-worker has a source of its own. The save that chooses a way is
 * served by one of them, which puts it in effect and says so; the others are
 * told and put the same way in effect, without saying it again.
 */
describe('RepositorySource: the way in effect, on several server-workers', () => {
  it('says which way was put in effect, to whoever listens', () => {
    const values: Record<string, string> = {};
    const { source: one } = source(values);
    const told: Array<string | null> = [];
    one.onTookEffect((mode) => told.push(mode));
    expect(one.mode()).toBeNull();

    values.gitMode = 'managed';
    // Saved, and not in effect until the save says so.
    expect(one.mode()).toBeNull();
    one.takeEffect();
    expect(one.mode()).toBe('managed');
    expect(told).toEqual(['managed']);
  });

  it('takes the way it is told, even before it has read the saved settings, and tells nobody', () => {
    // This worker still reads the settings as they were: nothing chosen.
    const { source: other } = source({});
    const told: Array<string | null> = [];
    other.onTookEffect((mode) => told.push(mode));

    expect(other.putInEffect('managed', { at: Date.now() + 1_000, by: 'w1' })).toBe(true);
    expect(other.mode()).toBe('managed');
    expect(other.answered()).toBe(true);
    // Told back, two workers would tell each other for ever.
    expect(told).toEqual([]);
  });

  /**
   * A telling can be long on its way and arrive after a newer one from
   * another worker. Taken, it would put the old way back, on a worker that
   * may hold the commit queue.
   */
  it('does not take a way told before the one it has, whichever worker told it', () => {
    const clock = 1_000;
    const values: Record<string, string> = {};
    const { source: first } = source(values, { now: () => clock, workerId: 'first' });
    const { source: second } = source(values, { now: () => clock, workerId: 'second' });
    const { source: listener } = source({}, { now: () => clock });
    const told: Array<{ mode: string | null; revision: ModeRevision }> = [];
    first.onTookEffect((mode, revision) => told.push({ mode, revision }));
    second.onTookEffect((mode, revision) => told.push({ mode, revision }));

    values.gitMode = 'managed';
    first.takeEffect();
    values.gitMode = 'token';
    values.kbRepoUrl = HOSTED.kbRepoUrl;
    // The second worker heard the first before it saved: its own is later, on a clock that has not moved.
    second.putInEffect(told[0]!.mode as never, told[0]!.revision);
    second.takeEffect();
    expect(told[1]!.revision.at).toBeGreaterThan(told[0]!.revision.at);

    // The listener hears the newer first, and the older late.
    expect(listener.putInEffect('token', told[1]!.revision)).toBe(true);
    expect(listener.putInEffect('managed', told[0]!.revision)).toBe(false);
    expect(listener.mode()).toBe('token');
    // And the same telling twice changes nothing the second time.
    expect(listener.putInEffect('token', told[1]!.revision)).toBe(false);
  });

  /**
   * Two workers that put a mode in effect in the same millisecond, neither
   * having heard the other, make revisions of the same moment. Each refusing
   * the other's would leave them on different repositories.
   */
  it('two ways put in effect at the same moment on two workers settle on the same one everywhere', () => {
    const clock = 5_000;
    const a = source({ gitMode: 'managed' }, { now: () => 1_000, workerId: 'worker-a' }).source;
    const b = source({ ...HOSTED, gitMode: 'token' }, { now: () => 1_000, workerId: 'worker-b' }).source;
    const told: Array<{ mode: string | null; revision: ModeRevision }> = [];
    a.onTookEffect((mode, revision) => told.push({ mode, revision }));
    b.onTookEffect((mode, revision) => told.push({ mode, revision }));
    const same = { at: clock };
    // Made at the same moment (the workers' clocks agree and neither has heard the other).
    a.putInEffect(null, { ...same, by: '' });
    b.putInEffect(null, { ...same, by: '' });
    a.takeEffect();
    b.takeEffect();
    expect(told[0]!.revision.at).toBe(told[1]!.revision.at);
    // Each hears the other's.
    a.putInEffect(told[1]!.mode as never, told[1]!.revision);
    b.putInEffect(told[0]!.mode as never, told[0]!.revision);
    expect(a.mode()).toBe(b.mode());
    // And a third worker lands on the same one, in whichever order it hears them.
    const c = source({}, { now: () => 1_000 }).source;
    c.putInEffect(told[1]!.mode as never, told[1]!.revision);
    c.putInEffect(told[0]!.mode as never, told[0]!.revision);
    const d = source({}, { now: () => 1_000 }).source;
    d.putInEffect(told[0]!.mode as never, told[0]!.revision);
    d.putInEffect(told[1]!.mode as never, told[1]!.revision);
    expect(c.mode()).toBe(a.mode());
    expect(d.mode()).toBe(a.mode());
  });

  it('after reading the way from the settings again, does not take a way told before that', () => {
    let clock = 1_000;
    const values: Record<string, string> = { gitMode: 'managed' };
    const { source: s } = source(values, { now: () => clock });
    clock = 2_000;
    values.gitMode = 'token';
    values.kbRepoUrl = HOSTED.kbRepoUrl;
    s.takeFromSettings();
    expect(s.mode()).toBe('token');
    // A telling this worker missed, made before that.
    expect(s.putInEffect('managed', { at: 1_500, by: 'w9' })).toBe(false);
    expect(s.mode()).toBe('token');
    // One told after it is taken.
    expect(s.putInEffect('managed', { at: 3_000, by: 'w9' })).toBe(true);
  });

  /**
   * A deployment can be moved to another repository without changing the way
   * it has one (another address, the same token). A worker that missed the
   * telling of that must find it as it finds a change of the way.
   */
  it('says the repository moved when the address did, within one way; and not when nothing did', () => {
    const values: Record<string, string> = { ...HOSTED, gitMode: 'token' };
    const { source: s } = source(values);
    expect(s.takeFromSettings()).toBe(false);
    values.kbRepoUrl = 'https://git.example.com/acme/another.git';
    expect(s.takeFromSettings()).toBe(true);
    expect(s.mode()).toBe('token');
    expect(s.takeFromSettings()).toBe(false);
    values.gitMode = 'managed';
    expect(s.takeFromSettings()).toBe(true);
  });

  /**
   * A worker that has just started reads the settings as they are. A telling
   * from before that, long on its way, must not put an older way over them.
   */
  it('a worker that has just started does not take a way told before it read its settings', () => {
    const { source: s } = source({ ...HOSTED, gitMode: 'token' }, { now: () => 9_000, settingsReadAt: 8_000 });
    expect(s.putInEffect('managed', { at: 7_000, by: 'w1' })).toBe(false);
    expect(s.mode()).toBe('token');
    // Told while it was reading, or after: taken.
    expect(s.putInEffect('managed', { at: 8_500, by: 'w1' })).toBe(true);
  });
});

describe('RepositorySource: a repository the deployment keeps', () => {
  it('is reached by its path, and presented nothing', () => {
    const { source: s, managed } = source({ gitMode: 'managed' });
    expect(s.url()).toBe(managed.path);
    expect(s.url()).toBe(path.join(root, 'managed-repository', MANAGED_REPOSITORY_DIR));
    expect(s.answered()).toBe(true);
    expect(s.credentials.token()).toBeNull();
  });

  /**
   * One mode's credential is never presented to another mode's repository.
   * A deployment that moved still has its old token stored, and it must not
   * ride along in the environment of every git call made against a folder.
   */
  it('is never presented the token of the repository the deployment had before', () => {
    const { source: s } = source({ ...HOSTED, gitMode: 'managed' }, { fallbackToken: 'from-the-environment' });
    expect(s.credentials.token()).toBeNull();
    expect(s.credentials.username()).toBe('x-access-token');
  });
});

describe('RepositorySource: a repository reached through a GitHub App', () => {
  const app = (overrides: Partial<GitHubAppRepository> = {}): GitHubAppRepository => ({
    url: () => 'https://github.com/acme/kb.git',
    token: () => 'an-installation-token',
    prepare: async () => undefined,
    answered: () => true,
    ...overrides,
  });

  it('asks the app for the address and the token', () => {
    const { source: s } = source({ gitMode: 'github-app', gitToken: 'a-leftover' }, { githubApp: app() });
    expect(s.url()).toBe('https://github.com/acme/kb.git');
    expect(s.credentials.token()).toBe('an-installation-token');
    expect(s.credentials.username()).toBe('x-access-token');
    expect(s.answered()).toBe(true);
  });

  it('renews the token before git is run, and only in this mode', async () => {
    let renewed = 0;
    const githubApp = app({ prepare: async () => void (renewed += 1) });
    await source({ gitMode: 'github-app' }, { githubApp }).source.credentials.prepare?.();
    await source(HOSTED, { githubApp }).source.credentials.prepare?.();
    await source({ gitMode: 'managed' }, { githubApp }).source.credentials.prepare?.();
    expect(renewed).toBe(1);
  });

  it("hands the app the runner's word that the host refused the token", async () => {
    const seen: unknown[] = [];
    const githubApp = app({ prepare: async (opts) => void seen.push(opts) });
    const { source: s } = source({ gitMode: 'github-app' }, { githubApp });
    await s.credentials.prepare?.({ refused: true });
    await s.credentials.prepare?.();
    expect(seen).toEqual([{ refused: true }, undefined]);
  });

  it('is unanswered on a deployment that has no such app', () => {
    const { source: s } = source({ gitMode: 'github-app' });
    expect(s.answered()).toBe(false);
    expect(s.url()).toBe('');
    expect(s.credentials.token()).toBeNull();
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
