import { execFile } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { repositoryDirOf } from '../../../shared/repository-dirs.js';
import { setLogger } from '../../../shared/logging.js';
import type { ILogger } from '../../../shared/logger.contract.js';
import {
  changeRequests as changeRequestsTable,
  deploymentSettings as deploymentSettingsTable,
  nodes as nodesTable,
  repositories as repositoriesTable,
  spaces as spacesTable,
  type Database,
  type DbExecutor,
} from '../../database/index.js';
import { DbNodeStore } from '../../nodes/index.js';
import { DeploymentSettingsService } from '../../settings/deployment-settings.service.js';
import { DbRepositoryStore, RepositoryRegistry } from '../../repositories/index.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { KbRepository } from '../../workspace/index.js';
import {
  DbRepositoryWork,
  DbSpaceStore,
  RepositoryFolders,
  SPACE_BIN_KEEPS_MS,
  SpaceBin,
  SpaceDirectory,
  SpaceRefusedError,
  SpaceSourceChange,
  SpacesService,
  ensureManagedSpaceRepository,
  type SpaceConnectionCheck,
} from '../index.js';

const run = promisify(execFile);
const KB = 'knowledge-base';
const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com'];

const git = async (cwd: string, ...args: string[]): Promise<string> => (await run('git', args, { cwd })).stdout.trim();
const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * Changing where a space keeps its content, removing a space, and the bin:
 * the real services over a scratch Postgres and real git. Bare repositories
 * in a temporary folder stand in for the git host, so the address rule and
 * the host's answer about a token are the two things stood in for.
 * Runs where `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('where a space keeps its content, and removing one', () => {
  let db: Database;
  let close: () => Promise<void>;
  let root: string;
  /** What the host says of an address instead of looking: for an address that answers and then fails. */
  let hostSays: SpaceConnectionCheck | null;
  /** The time the bin reads. */
  let now: Date;
  /** The first repository's address: a host nobody reaches, unless a test puts a bare repository there. */
  let firstUrl: string;

  const build = () => {
    const runner = new NodeGitRunner(60_000);
    const kb = testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } });
    const backups = join(root, 'backups');
    const workspaces = join(root, 'workspaces');
    const primaryDir = join(backups, '.kb-repositories', 'primary', `${KB}.git`);
    const managedRoot = join(backups, 'managed-repositories');
    const managedDir = (key: string) => join(managedRoot, key, `${KB}.git`);
    const storeDir = (key: string) => repositoryDirOf(primaryDir, key);
    const repositories = new DbRepositoryStore(db);
    const spaces = new DbSpaceStore(db, new DbNodeStore(db));
    const registry = new RepositoryRegistry({
      store: repositories,
      kb,
      managedUrl: managedDir,
      unseal: (sealed) => sealed.replace(/^sealed:/, ''),
    });
    const directory = new SpaceDirectory({ spaces, repositories, defaults: kb });
    const transact = <T>(fn: (tx: DbExecutor) => Promise<T>) => db.transaction((tx) => fn(tx));
    const forgotten: string[] = [];
    const folders = new RepositoryFolders({
      primaryRepositoryDir: primaryDir,
      perBranchRoots: [workspaces, backups],
      managedRoot,
      forgotten: (workspaceId) => forgotten.push(workspaceId),
    });
    const bin = new SpaceBin({ spaces, repositories, registry, transact, folders, now: () => now });
    /** The local store of a repository that has a row, as the server makes it. */
    const openRepository = async (key: string) => {
      await registry.load();
      await new KbRepository({ key, dir: key === 'primary' ? primaryDir : storeDir(key), kbRepoUrl: () => registry.urlOf(key), gitRunner: runner }).ensure();
    };
    const checkConnection = async ({ url }: { url: string }): Promise<SpaceConnectionCheck> => {
      if (hostSays) return hostSays;
      try {
        const heads = (await git(root, 'ls-remote', '--heads', url))
          .split('\n')
          .filter(Boolean)
          .map((line) => line.split('\t')[1]!.replace('refs/heads/', ''));
        return { outcome: 'connected', branches: heads, defaultBranch: heads.includes('main') ? 'main' : (heads[0] ?? null), empty: heads.length === 0 };
      } catch {
        return { outcome: 'rejected', error: 'The repository could not be reached.' };
      }
    };
    const seal = (token: string) => `sealed:${token}`;
    const sourceChange = new SpaceSourceChange({
      spaces,
      repositories,
      registry,
      directory,
      transact,
      seal,
      addressProblem: () => null,
      checkConnection,
      git: runner,
      managedDir,
      storeDir,
      openRepository,
      work: new DbRepositoryWork(db),
      bin,
      folders,
      author: { name: 'Hexis', email: 'hexis@example.com' },
    });
    // The deployment's settings, where the composition root keeps that the first spaces were made (`firstSpacesSeeded`).
    const settings = new DeploymentSettingsService(db, Buffer.alloc(32, 7).toString('base64'), undefined, { env: {} });
    const service = new SpacesService({
      spaces,
      repositories,
      registry,
      directory,
      transact,
      seal,
      addressProblem: () => null,
      checkConnection,
      ensureManagedRepository: (key, defaultBranch) =>
        ensureManagedSpaceRepository(runner, managedDir(key), defaultBranch, { name: 'Hexis', email: 'hexis@example.com' }),
      sourceChange,
      bin,
      first: {
        facts: () => ({ source: 'external' as const, url: firstUrl, defaultBranch: 'main' }),
        folders: () => ({ knowledge: 'KnowledgeBase', skills: 'Skills', plugins: 'Plugins', dashboards: 'Dashboards' }),
        // A deployment set up before D114: the old template's folders are at its root.
        rootNames: async () => ['KnowledgeBase', 'Skills', 'Plugins'],
        // As the composition root wires it: made once, so spaces all removed since do not come back.
        seeded: {
          was: async () => {
            await settings.load();
            return settings.resolve('firstSpacesSeeded') === 'true';
          },
          mark: async () => {
            await settings.recordIfAbsent('firstSpacesSeeded', 'true', null);
          },
        },
      },
    });
    return { service, repositories, spaces, bin, managedDir, storeDir, workspaces, openRepository, forgotten };
  };

  /** A bare repository on "the host", empty. */
  const hostRepository = async (name: string): Promise<string> => {
    const dir = join(root, 'host', `${name}.git`);
    await mkdir(dirname(dir), { recursive: true });
    await git(root, 'init', '-q', '--bare', '--initial-branch=main', dir);
    return dir;
  };

  /** One more commit on `branch` of the bare repository `bare`, as someone who cloned it would make it. */
  const commitInto = async (bare: string, branch: string, files: Record<string, string>, message: string): Promise<string> => {
    const work = await mkdtemp(join(root, 'work-'));
    await git(root, 'clone', '-q', bare, work);
    const there = await git(work, 'ls-remote', '--heads', 'origin', branch);
    await git(work, 'checkout', '-q', ...(there ? [branch] : ['-B', branch]));
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(work, path)), { recursive: true });
      await writeFile(join(work, path), content);
    }
    await git(work, 'add', '.');
    await git(work, ...IDENTITY, 'commit', '-qm', message);
    await git(work, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    return git(work, 'rev-parse', 'HEAD');
  };

  const tipOf = (dir: string, ref: string): Promise<string | null> => git(dir, 'rev-parse', '--verify', '--quiet', ref).catch(() => null);
  const fileAt = (dir: string, ref: string, path: string): Promise<string | null> =>
    run('git', ['show', `${ref}:${path}`], { cwd: dir }).then(
      (r) => r.stdout,
      () => null,
    );
  const refusal = async (attempt: Promise<unknown>): Promise<SpaceRefusedError> => {
    const err = await attempt.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SpaceRefusedError);
    return err as SpaceRefusedError;
  };
  const kindOf = (err: SpaceRefusedError): unknown => (err.payload as { kind?: unknown } | undefined)?.kind;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('space_source_change'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);
  beforeEach(async () => {
    firstUrl = 'https://git.example.com/acme/kb.git';
    await db.delete(changeRequestsTable);
    await db.delete(nodesTable).where(sql`${nodesTable.spaceId} is not null`);
    await db.delete(spacesTable);
    await db.delete(nodesTable);
    await db.delete(repositoriesTable);
    // A new deployment each time: it has not made its first spaces yet.
    await db.delete(deploymentSettingsTable);
    root = await mkdtemp(join(tmpdir(), 'space-source-'));
    hostSays = null;
    now = new Date();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  describe('a space kept by Hexis is connected to a git repository', () => {
    it(
      'copies the content with its history to the empty repository, moves the space, and takes the old repository off the deployment',
      async () => {
        const p = build();
        const made = await p.service.create({ app: 'knowledge', name: 'Team Handbook', creatorEmail: 'admin@example.com' });
        expect(made).toMatchObject({ source: 'hexis', repositoryKey: 'team-handbook' });
        const kept = p.managedDir('team-handbook');
        await commitInto(kept, 'main', { 'Welcome.md': '# Welcome\n' }, 'Add the welcome page');
        const tip = await commitInto(kept, 'main', { 'Guide/Start.md': '# Start\n' }, 'Add the guide');
        // What this server holds of it: its local store, and a working copy of its default branch.
        await p.openRepository('team-handbook');
        const workingCopy = join(p.workspaces, '~team-handbook~main', KB);
        await mkdir(workingCopy, { recursive: true });
        const host = await hostRepository('handbook');

        const changed = await p.service.update(made.id, { source: { kind: 'mirror', url: host, token: 'secret', syncDirection: 'both' } });

        expect(changed).toMatchObject({ id: made.id, name: 'Team Handbook', source: 'mirror', folder: '' });
        expect(changed!.repositoryKey).not.toBe('team-handbook');
        expect(changed!.mirror).toMatchObject({ url: host, branch: 'main', hasToken: true, syncDirection: 'both' });
        // The host has the branch, at the same commit, with every commit before it.
        expect(await tipOf(host, 'refs/heads/main')).toBe(tip);
        expect(await git(host, 'rev-list', '--count', 'main')).toBe('3');
        expect(await fileAt(host, 'main', 'Guide/Start.md')).toBe('# Start\n');
        // And this server's store of the new repository is where a fetch from the host would leave it.
        expect(await tipOf(p.storeDir(changed!.repositoryKey!), 'refs/remotes/origin/main')).toBe(tip);
        // The old repository is gone: its row, its folders, its working copy.
        expect(await p.repositories.byKey('team-handbook')).toBeNull();
        expect(await exists(dirname(kept))).toBe(false);
        expect(await exists(dirname(p.storeDir('team-handbook')))).toBe(false);
        expect(await exists(dirname(workingCopy))).toBe(false);
        expect(p.forgotten).toEqual(['~team-handbook~main']);
      },
      PG_TEST_TIMEOUT,
    );

    it(
      'refuses a repository that has content, and one this deployment already mirrors',
      async () => {
        const p = build();
        const made = await p.service.create({ app: 'knowledge', name: 'Notes' });
        const full = await hostRepository('full');
        await commitInto(full, 'main', { 'README.md': 'theirs\n' }, 'Theirs');

        const notEmpty = await refusal(p.service.update(made.id, { source: { kind: 'mirror', url: full, token: 'secret' } }));
        expect(kindOf(notEmpty)).toBe('repository-not-empty');
        expect(notEmpty.message).toMatch(/only to an empty repository/);
        expect(notEmpty.message).toMatch(/make a new space that mirrors it/);

        await p.service.create({ app: 'knowledge', name: 'Theirs', mirror: { url: full, token: 'secret' } });
        const mirrored = await refusal(p.service.update(made.id, { source: { kind: 'mirror', url: full, token: 'secret' } }));
        expect(kindOf(mirrored)).toBe('repository-already-mirrored');

        // Nothing moved: the space is where it was, and the host's repository holds what it held.
        expect(await p.service.get(made.id)).toMatchObject({ source: 'hexis', repositoryKey: 'notes' });
        expect(await git(full, 'rev-list', '--count', 'main')).toBe('1');
      },
      PG_TEST_TIMEOUT,
    );

    it(
      'refuses while a change request is open or a draft is not merged, and says which',
      async () => {
        const p = build();
        const made = await p.service.create({ app: 'knowledge', name: 'Notes' });
        const kept = p.managedDir('notes');
        const host = await hostRepository('notes-host');

        // A draft with a commit the default branch does not have.
        await commitInto(kept, 'alice/draft', { 'Idea.md': 'an idea\n' }, 'An idea');
        const draft = await refusal(p.service.update(made.id, { source: { kind: 'mirror', url: host, token: 'secret' } }));
        expect(kindOf(draft)).toBe('space-has-open-work');
        expect(draft.message).toMatch(/the draft "alice\/draft"/);
        expect(draft.message).toMatch(/Merge or close it first/);
        await git(kept, 'branch', '-D', 'alice/draft');

        // A change request between two branches of its repository. The title and the author are never read here.
        await db.execute(sql`
          insert into change_requests (source_branch, target_branch, title, author_email, author_email_bidx, author_name)
          values ('~notes~bob/fix', '~notes~main', 'x', 'x', 'x', 'x')
        `);
        const request = await refusal(p.service.update(made.id, { source: { kind: 'mirror', url: host, token: 'secret' } }));
        expect(kindOf(request)).toBe('space-has-open-work');
        expect(request.message).toMatch(/the change request #\d+/);

        expect(await p.service.get(made.id)).toMatchObject({ source: 'hexis', repositoryKey: 'notes' });
        expect(await tipOf(host, 'refs/heads/main')).toBeNull();

        // Closed, it no longer stands in the way.
        await db.execute(sql`update change_requests set state = 'closed'`);
        expect(await p.service.update(made.id, { source: { kind: 'mirror', url: host, token: 'secret' } })).toMatchObject({ source: 'mirror' });
      },
      PG_TEST_TIMEOUT,
    );

    it(
      'leaves the space working where it was when the host refuses the content',
      async () => {
        const p = build();
        const made = await p.service.create({ app: 'knowledge', name: 'Notes' });
        const kept = p.managedDir('notes');
        const tip = await commitInto(kept, 'main', { 'A.md': 'a\n' }, 'A');
        // A host that answers the check, and then refuses every push.
        const host = await hostRepository('guarded');
        const hook = join(host, 'hooks', 'pre-receive');
        await mkdir(dirname(hook), { recursive: true });
        await writeFile(hook, '#!/bin/sh\necho "pushes are closed" >&2\nexit 1\n');
        await chmod(hook, 0o755);

        const failed = await refusal(p.service.update(made.id, { source: { kind: 'mirror', url: host, token: 'secret' } }));
        expect(kindOf(failed)).toBe('space-source-change-failed');
        expect(failed.message).toMatch(/the space stays as it was/);

        expect(await p.service.get(made.id)).toMatchObject({ source: 'hexis', repositoryKey: 'notes' });
        expect(await tipOf(kept, 'refs/heads/main')).toBe(tip);
        // The repository made for the change is gone again: no row, and no folder.
        expect((await p.repositories.list()).map((r) => r.key)).toEqual(['notes']);
        expect(await exists(dirname(p.storeDir('guarded')))).toBe(false);
        expect(await tipOf(host, 'refs/heads/main')).toBeNull();

        // And one that cannot be reached at all, after it answered the check.
        hostSays = { outcome: 'connected', branches: [], defaultBranch: null, empty: true };
        const gone = await refusal(p.service.update(made.id, { source: { kind: 'mirror', url: join(root, 'host', 'nowhere.git'), token: 'secret' } }));
        expect(kindOf(gone)).toBe('space-source-change-failed');
        expect((await p.repositories.list()).map((r) => r.key)).toEqual(['notes']);
        expect(await p.service.get(made.id)).toMatchObject({ source: 'hexis', repositoryKey: 'notes' });
      },
      PG_TEST_TIMEOUT,
    );
  });

  describe('a mirror stops mirroring and is kept by Hexis', () => {
    it(
      'keeps the whole repository with its history, leaves the host alone, and takes the mirror off the deployment',
      async () => {
        const p = build();
        const host = await hostRepository('docs');
        await commitInto(host, 'main', { 'One.md': 'one\n' }, 'One');
        const tip = await commitInto(host, 'main', { 'Two.md': 'two\n' }, 'Two');
        const made = await p.service.create({ app: 'knowledge', name: 'Product Docs', mirror: { url: host, token: 'secret' } });
        const mirrorKey = made.repositoryKey!;
        await p.openRepository(mirrorKey);

        const changed = await p.service.update(made.id, { source: { kind: 'hexis' } });

        expect(changed).toMatchObject({ id: made.id, source: 'hexis', folder: '', mirror: null });
        const kept = p.managedDir(changed!.repositoryKey!);
        expect(changed!.defaultBranch).toBe(`~${changed!.repositoryKey}~main`);
        expect(await tipOf(kept, 'refs/heads/main')).toBe(tip);
        expect(await git(kept, 'rev-list', '--count', 'main')).toBe('2');
        expect(await fileAt(kept, 'main', 'Two.md')).toBe('two\n');
        // The host's repository is as it was.
        expect(await tipOf(host, 'refs/heads/main')).toBe(tip);
        expect(await git(host, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
        // The mirror is gone from this deployment.
        expect(await p.repositories.byKey(mirrorKey)).toBeNull();
        expect(await exists(dirname(p.storeDir(mirrorKey)))).toBe(false);
      },
      PG_TEST_TIMEOUT,
    );

    it(
      'keeps a folder of the repository as the root of the new one, and leaves the mirror for the other space that shows it',
      async () => {
        const p = build();
        const host = await hostRepository('mono');
        await commitInto(host, 'main', { 'docs/Guide.md': 'guide\n', 'docs/deep/More.md': 'more\n', 'other/Else.md': 'else\n' }, 'All of it');
        const docs = await p.service.create({ app: 'knowledge', name: 'Docs', mirror: { url: host, token: 'secret', folder: 'docs' } });
        const other = await p.service.create({ app: 'knowledge', name: 'Other', mirror: { url: host, folder: 'other' } });
        const mirrorKey = docs.repositoryKey!;
        expect(other.repositoryKey).toBe(mirrorKey);
        await p.openRepository(mirrorKey);

        const changed = await p.service.update(docs.id, { source: { kind: 'hexis' } });

        expect(changed).toMatchObject({ source: 'hexis', folder: '' });
        const kept = p.managedDir(changed!.repositoryKey!);
        expect((await git(kept, 'ls-tree', '-r', '--name-only', 'main')).split('\n')).toEqual(['Guide.md', 'deep/More.md']);
        expect(await fileAt(kept, 'main', 'Guide.md')).toBe('guide\n');
        // One commit: the folder as it was, without the history of the repository around it.
        expect(await git(kept, 'rev-list', '--count', 'main')).toBe('1');
        // The other space still shows the mirror, which stays, with nothing of the copy left in it.
        expect(await p.service.get(other.id)).toMatchObject({ source: 'mirror', repositoryKey: mirrorKey, folder: 'other' });
        expect(await exists(p.storeDir(mirrorKey))).toBe(true);
        expect(await git(p.storeDir(mirrorKey), 'for-each-ref', 'refs/kb-space-export')).toBe('');
      },
      PG_TEST_TIMEOUT,
    );

    it(
      'refuses a mirror that is not open on this server yet, and makes nothing',
      async () => {
        const p = build();
        const host = await hostRepository('docs');
        await commitInto(host, 'main', { 'One.md': 'one\n' }, 'One');
        const made = await p.service.create({ app: 'knowledge', name: 'Docs', mirror: { url: host, token: 'secret' } });

        const refused = await refusal(p.service.update(made.id, { source: { kind: 'hexis' } }));
        expect(kindOf(refused)).toBe('space-repository-unreadable');
        expect(await p.service.get(made.id)).toMatchObject({ source: 'mirror' });
        expect(await exists(dirname(p.managedDir('docs')))).toBe(false);
      },
      PG_TEST_TIMEOUT,
    );
  });

  describe('a space the deployment was set up with', () => {
    it(
      'moves its content to a repository Hexis keeps, like any folder of a mirror; the first repository stays, and the last move logs no error',
      async () => {
        firstUrl = await hostRepository('kb');
        await commitInto(
          firstUrl,
          'main',
          { 'KnowledgeBase/About.md': 'about\n', 'Skills/s/SKILL.md': 'skill\n', 'Plugins/p/x.tool': 'tool\n', 'Outside.md': 'outside\n' },
          'Before spaces',
        );
        const p = build();
        await p.service.seedFirstSpaces();
        const firsts = await p.service.list();
        expect(firsts.map((s) => [s.name, s.source, s.repositoryKey])).toEqual([
          ['KnowledgeBase', 'mirror', 'primary'],
          ['Plugins', 'mirror', 'primary'],
          ['Skills', 'mirror', 'primary'],
        ]);
        await p.openRepository('primary');

        const errors: string[] = [];
        const quiet = (): ILogger => ({
          debug: () => {},
          info: () => {},
          warn: () => {},
          error: (message) => void errors.push(message),
          child: () => quiet(),
        });
        const previous = setLogger(quiet());
        try {
          for (const space of firsts) {
            const changed = await p.service.update(space.id, { source: { kind: 'hexis' } });
            expect(changed).toMatchObject({ id: space.id, source: 'hexis', folder: '', mirror: null });
            expect(changed!.repositoryKey).not.toBe('primary');
          }
        } finally {
          setLogger(previous);
        }
        const knowledge = (await p.service.get(firsts[0]!.id))!;
        expect(await fileAt(p.managedDir(knowledge.repositoryKey!), 'main', 'About.md')).toBe('about\n');
        // No space shows the first repository any more; it is kept, with what is in no space.
        expect(await p.repositories.byKey('primary')).toMatchObject({ source: 'external', url: firstUrl });
        expect(errors).toEqual([]);
      },
      PG_TEST_TIMEOUT,
    );

    it(
      'is removed like any space: the bin purges it after 30 days and keeps the first repository',
      async () => {
        const p = build();
        await p.service.seedFirstSpaces();
        const [first] = await p.service.list('knowledge');
        expect(await p.service.remove(first!.id)).toBe(true);
        expect(await p.service.get(first!.id)).toBeNull();
        const day = 24 * 60 * 60 * 1000;
        now = new Date(Date.now() + SPACE_BIN_KEEPS_MS + day);
        await p.bin.empty();
        expect(await p.spaces.list({ includeDeleted: true })).toHaveLength(2);
        expect(await p.repositories.byKey('primary')).toMatchObject({ source: 'external' });
        // The repository is refused by the bin, whoever asks.
        expect(kindOf(await refusal(p.bin.discardRepository((await p.repositories.byKey('primary'))!.id)))).toBe('repository-primary-reserved');
      },
      PG_TEST_TIMEOUT,
    );

    // Was pinned: `seedFirstSpaces` made the first spaces again "while no space exists", so once the
    // bin had purged every one of them the next start made them again. The deployment now remembers
    // that they were made (`firstSpacesSeeded`, wired above as the composition root wires it).
    it(
      'does not come back at the next start once every first space was removed and the bin purged them',
      async () => {
        const p = build();
        await p.service.seedFirstSpaces();
        for (const space of await p.service.list()) expect(await p.service.remove(space.id)).toBe(true);
        now = new Date(Date.now() + SPACE_BIN_KEEPS_MS + 24 * 60 * 60 * 1000);
        await p.bin.empty();
        expect(await p.spaces.list({ includeDeleted: true })).toEqual([]);
        // The next start of the server.
        await p.service.seedFirstSpaces();
        expect((await p.service.list()).map((s) => s.name)).toEqual([]);
      },
      PG_TEST_TIMEOUT,
    );
  });

  describe('removing a space', () => {
    it(
      'disconnects a mirror at once: the space and the repository leave this deployment, and the host keeps everything',
      async () => {
        const p = build();
        const host = await hostRepository('mono');
        const tip = await commitInto(host, 'main', { 'docs/Guide.md': 'guide\n', 'other/Else.md': 'else\n' }, 'All of it');
        const docs = await p.service.create({ app: 'knowledge', name: 'Docs', mirror: { url: host, token: 'secret', folder: 'docs' } });
        const other = await p.service.create({ app: 'knowledge', name: 'Other', mirror: { url: host, folder: 'other' } });
        const mirrorKey = docs.repositoryKey!;
        await p.openRepository(mirrorKey);

        // While another space shows the repository, only the space goes.
        expect(await p.service.remove(docs.id)).toBe(true);
        expect(await p.spaces.byId(docs.id)).toBeNull();
        expect(await p.repositories.byKey(mirrorKey)).not.toBeNull();
        expect(await exists(p.storeDir(mirrorKey))).toBe(true);

        // The last space takes the repository with it, here. Nothing is done on the host.
        expect(await p.service.remove(other.id)).toBe(true);
        expect(await p.spaces.list({ includeDeleted: true })).toEqual([]);
        expect(await p.repositories.byKey(mirrorKey)).toBeNull();
        expect(await exists(dirname(p.storeDir(mirrorKey)))).toBe(false);
        expect(await tipOf(host, 'refs/heads/main')).toBe(tip);
        // Removing it again finds nothing.
        expect(await p.service.remove(other.id)).toBe(false);
      },
      PG_TEST_TIMEOUT,
    );

    it(
      'keeps a space kept by Hexis in the bin for 30 days, then deletes it with its repository; its name is free at once',
      async () => {
        const p = build();
        const made = await p.service.create({ app: 'knowledge', name: 'Team Handbook' });
        const kept = p.managedDir('team-handbook');
        await commitInto(kept, 'main', { 'Welcome.md': '# Welcome\n' }, 'Add the welcome page');
        const nodes = new DbNodeStore(db);
        await nodes.upsertFile({ spaceId: made.id, path: 'Welcome.md', kind: 'page', name: 'Welcome', content: '# Welcome\n' });

        expect(await p.service.remove(made.id)).toBe(true);
        expect(await p.service.list()).toEqual([]);
        // In the bin: everything is still there.
        expect((await p.spaces.byId(made.id))?.deletedAt).toBeInstanceOf(Date);
        expect(await p.repositories.byKey('team-handbook')).not.toBeNull();
        expect(await exists(kept)).toBe(true);

        // A new space takes the name, in a repository of its own.
        const again = await p.service.create({ app: 'knowledge', name: 'Team Handbook' });
        expect(again).toMatchObject({ source: 'hexis', repositoryKey: 'team-handbook-2' });

        const [emptying] = p.bin.jobs();
        expect(emptying).toMatchObject({ name: 'space-bin-empty', runs: 'once' });
        // Too early: nothing goes.
        const day = 24 * 60 * 60_000;
        now = new Date(Date.now() + SPACE_BIN_KEEPS_MS - day);
        await emptying!.run(new AbortController().signal);
        expect(await p.repositories.byKey('team-handbook')).not.toBeNull();
        expect(await nodes.byPath(made.id, 'Welcome.md')).not.toBeNull();

        // After 30 days: the space, its nodes, and the repository with its folder.
        now = new Date(Date.now() + SPACE_BIN_KEEPS_MS + day);
        await emptying!.run(new AbortController().signal);
        expect(await p.spaces.byId(made.id)).toBeNull();
        expect(await nodes.get(made.id)).toBeNull();
        expect(await db.select().from(nodesTable).where(sql`${nodesTable.spaceId} = ${made.id}`)).toEqual([]);
        expect(await p.repositories.byKey('team-handbook')).toBeNull();
        expect(await exists(dirname(kept))).toBe(false);
        // The space made since is untouched.
        expect(await p.service.get(again.id)).toMatchObject({ name: 'Team Handbook', repositoryKey: 'team-handbook-2' });
        expect(await exists(p.managedDir('team-handbook-2'))).toBe(true);
      },
      PG_TEST_TIMEOUT,
    );

    it(
      'never takes a repository a live space uses, nor the first one',
      async () => {
        const p = build();
        const made = await p.service.create({ app: 'knowledge', name: 'Notes' });
        const row = (await p.repositories.byKey('notes'))!;
        expect(kindOf(await refusal(p.bin.discardRepository(row.id)))).toBe('repository-in-use');
        expect(await exists(p.managedDir('notes'))).toBe(true);
        const first = await p.repositories.ensureFirst({ source: 'external', url: 'https://git.example.com/acme/kb.git', defaultBranch: 'main' });
        expect(kindOf(await refusal(p.bin.discardRepository(first.id)))).toBe('repository-primary-reserved');
        expect(await p.service.get(made.id)).toMatchObject({ source: 'hexis' });
      },
      PG_TEST_TIMEOUT,
    );
  });
});
