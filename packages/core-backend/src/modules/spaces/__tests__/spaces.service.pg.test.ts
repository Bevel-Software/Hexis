import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { repositories as repositoriesTable, spaces as spacesTable, nodes as nodesTable, type Database } from '../../database/index.js';
import { DbNodeStore } from '../../nodes/index.js';
import { DbRepositoryStore, RepositoryRegistry } from '../../repositories/index.js';
import { DbSpaceStore, SpaceRefusedError } from '../index.js';
import { SpaceDirectory } from '../space-directory.js';
import { SpacesService, normalizedRepositoryUrl, repositoryKeyFromName, type SpaceConnectionCheck } from '../spaces.service.js';

/**
 * Making and changing spaces, over the real stores. The git host and the
 * disk are the two things stood in for: what the host answers about an
 * address and a token, and the making of a repository Hexis keeps.
 * Runs where `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('SpacesService', () => {
  let db: Database;
  let close: () => Promise<void>;

  /** What the host answers next. */
  let host: SpaceConnectionCheck;
  const checkConnection = vi.fn(async () => host);
  const ensureManagedRepository = vi.fn(async () => undefined);
  /** Where the creator's rule on the top of a new space is written, in the transaction that makes the space. */
  const grantOwner = vi.fn(async () => undefined);
  const ownerGranted = vi.fn(() => undefined);
  let rootNames: string[];
  /** The first repository's default branch; `''` on a deployment that has not been set up. */
  let firstDefaultBranch: string;
  /** Whether the first repository is on a host (`external`) or kept by Hexis (`managed`). */
  let firstSource: 'external' | 'managed';
  /** The first repository's address on its host, as the settings say it. */
  const FIRST_URL = 'https://git.example.com/acme/kb.git';
  /** The deployment's own connection to its git host and what it reaches; null when it has none. */
  let connection: { token: string; reaches: Array<{ fullName: string; url: string }> } | null;

  const build = (opts: { seal?: boolean; moreFolders?: string[] } = {}) => {
    const kb = testKbContext({ branchModel: { defaultBranch: 'main', protectedBranches: ['main'] } });
    const repositories = new DbRepositoryStore(db);
    const spaces = new DbSpaceStore(db, new DbNodeStore(db));
    const registry = new RepositoryRegistry({
      store: repositories,
      kb,
      managedUrl: (key) => `/managed/${key}.git`,
      unseal: (sealed) => sealed.replace(/^sealed:/, ''),
    });
    const directory = new SpaceDirectory({ spaces, repositories, defaults: kb });
    const service = new SpacesService({
      spaces,
      repositories,
      registry,
      directory,
      transact: (fn) => db.transaction((tx) => fn(tx)),
      seal: opts.seal === false ? null : (token) => `sealed:${token}`,
      addressProblem: (url) => (url.startsWith('https://') ? null : 'The address must start with https://.'),
      checkConnection,
      ensureManagedRepository,
      grantOwner,
      ownerGranted,
      connectedToken: async (url) => (connection?.reaches.some((r) => r.url === url) ? connection.token : null),
      connectedRepositories: async () => connection?.reaches ?? null,
      connectedRepositoryInside: async (fullName, branch) =>
        connection?.reaches.some((r) => r.fullName === fullName)
          ? { defaultBranch: 'main', branch: branch ?? 'main', branches: ['main', 'release'], folders: ['guides', 'skills'] }
          : null,
      first: {
        facts: () => ({ source: firstSource, url: firstSource === 'external' ? FIRST_URL : null, defaultBranch: firstDefaultBranch }),
        folders: () => ({ knowledge: 'KnowledgeBase', skills: 'Skills', plugins: 'Plugins', dashboards: 'Dashboards' }),
        moreFolders: opts.moreFolders,
        rootNames: async () => rootNames,
      },
    });
    return { kb, repositories, spaces, registry, directory, service };
  };

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('spaces_service'));
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  beforeEach(async () => {
    await db.delete(spacesTable);
    await db.delete(nodesTable);
    await db.delete(repositoriesTable);
    checkConnection.mockClear();
    ensureManagedRepository.mockClear();
    grantOwner.mockReset();
    ownerGranted.mockClear();
    host ={ outcome: 'connected', branches: ['main', 'release'], defaultBranch: 'main', empty: false };
    rootNames = ['KnowledgeBase', 'Skills', 'Plugins', 'Data', 'Agents', 'roles.yaml'];
    firstDefaultBranch = 'main';
    connection = null;
    firstSource = 'external';
  });

  describe('the first spaces', () => {
    it('are the folders the deployment had, each named after its folder', async () => {
      const { service, directory } = build();
      await service.seedFirstSpaces();
      const made = await service.list();
      expect(made.map((s) => [s.app, s.name, s.source, s.folder, s.repositoryKey])).toEqual([
        ['knowledge', 'KnowledgeBase', 'mirror', 'KnowledgeBase', 'primary'],
        ['skills', 'Plugins', 'mirror', 'Plugins', 'primary'],
        ['skills', 'Skills', 'mirror', 'Skills', 'primary'],
      ]);
      // Every path written before spaces existed leads where it led.
      expect(directory.resolve('main', 'KnowledgeBase/a.md')).toMatchObject({ repositoryKey: 'primary', branch: '~primary~main', path: 'KnowledgeBase/a.md' });
    });

    it('are made when first asked for, on a deployment set up after it started', async () => {
      // Started before the setup screen was done: no repository, so no spaces.
      firstDefaultBranch = '';
      const { service } = build();
      await service.seedFirstSpaces();
      expect(await service.list()).toEqual([]);
      // The setup screen gave it a repository. Nothing starts the server again.
      firstDefaultBranch = 'main';
      expect((await service.list()).map((s) => s.name)).toEqual(['KnowledgeBase', 'Plugins', 'Skills']);
      expect((await service.list('knowledge')).map((s) => s.name)).toEqual(['KnowledgeBase']);
    });

    it('include the dashboards folder when the deployment has one', async () => {
      rootNames.push('Dashboards');
      const { service } = build();
      await service.seedFirstSpaces();
      expect((await service.list('knowledge')).map((s) => s.name)).toEqual(['Dashboards', 'KnowledgeBase']);
    });

    it('include the folders the distribution kept pages in, those that are there', async () => {
      const { service } = build({ moreFolders: ['Agents', 'Data', 'Workflows'] });
      await service.seedFirstSpaces();
      expect((await service.list('knowledge')).map((s) => [s.name, s.folder])).toEqual([
        ['Agents', 'Agents'],
        ['Data', 'Data'],
        ['KnowledgeBase', 'KnowledgeBase'],
      ]);
    });

    it('are none on a new deployment, which has none of the folders (D114), and the first repository is still written', async () => {
      rootNames = ['access.md', '.bevelignore', 'mcp-description.md'];
      const { service, repositories } = build();
      await service.seedFirstSpaces();
      expect(await service.list()).toEqual([]);
      expect(await repositories.byKey('primary')).toMatchObject({ source: 'external', defaultBranch: 'main' });
    });

    it('are only the folders that are there: one the deployment removed is not made again', async () => {
      rootNames = ['KnowledgeBase', 'Plugins'];
      const { service } = build();
      await service.seedFirstSpaces();
      expect((await service.list()).map((s) => [s.app, s.name])).toEqual([
        ['knowledge', 'KnowledgeBase'],
        ['skills', 'Plugins'],
      ]);
    });

    it('take a later folder in only while no space exists', async () => {
      rootNames = [];
      const { service } = build();
      await service.seedFirstSpaces();
      expect(await service.list()).toEqual([]);
      // Somebody pushed a knowledge folder to the first repository: still no space, so it is a first space.
      rootNames = ['KnowledgeBase'];
      await service.seedFirstSpaces();
      expect((await service.list()).map((s) => s.name)).toEqual(['KnowledgeBase']);
      rootNames = ['KnowledgeBase', 'Skills'];
      await service.seedFirstSpaces();
      expect((await service.list()).map((s) => s.name)).toEqual(['KnowledgeBase']);
    });

    it('are made once, and can be removed like any space, the first repository staying', async () => {
      const { service, repositories } = build();
      await service.seedFirstSpaces();
      await service.seedFirstSpaces();
      expect(await service.list()).toHaveLength(3);
      const [first] = await service.list();
      expect(await service.remove(first!.id)).toBe(true);
      expect((await service.list()).map((s) => s.id)).not.toContain(first!.id);
      expect(await service.list()).toHaveLength(2);
      expect(await repositories.byKey('primary')).toMatchObject({ source: 'external', url: FIRST_URL });
      // A start after the removal does not make it again: a removed space still counts.
      await service.seedFirstSpaces();
      expect(await service.list()).toHaveLength(2);
    });
  });

  describe('the first repository', () => {
    it('is written from the settings once: one row, on its host; a later start leaves the row as it is', async () => {
      const { service, repositories } = build();
      await service.seedFirstSpaces();
      const row = (await repositories.byKey('primary'))!;
      expect(row).toMatchObject({ source: 'external', url: FIRST_URL, defaultBranch: 'main' });
      firstDefaultBranch = 'trunk';
      await service.seedFirstSpaces();
      // The row is the first repository's from then on: what the settings say later is not read into it.
      expect(await repositories.byKey('primary')).toMatchObject({ id: row.id, defaultBranch: 'main' });
      expect((await repositories.list()).filter((r) => r.key === 'primary')).toHaveLength(1);
      // The spaces were made once.
      expect(await service.list()).toHaveLength(3);
    });

    it('shows its spaces as mirrors, with the mirror block, when its row is on a host with an address', async () => {
      const { service } = build();
      await service.seedFirstSpaces();
      for (const space of await service.list()) {
        expect(space).toMatchObject({ source: 'mirror', repositoryKey: 'primary' });
        expect(space.mirror).toMatchObject({ url: FIRST_URL, branch: 'main', syncDirection: 'hexis' });
      }
    });

    it('shows its spaces as kept by Hexis, with no mirror block, when Hexis keeps it', async () => {
      firstSource = 'managed';
      const { service } = build();
      await service.seedFirstSpaces();
      const listed = await service.list();
      expect(listed).toHaveLength(3);
      for (const space of listed) {
        expect(space).toMatchObject({ source: 'hexis', repositoryKey: 'primary', mirror: null });
      }
    });

    it('takes a sync setting on a first space when its repository is on a host, like any mirror', async () => {
      const { service, repositories } = build();
      const [first] = await service.list('knowledge');
      expect((await service.update(first!.id, { syncDirection: 'both' }))!.mirror).toMatchObject({ syncDirection: 'both' });
      expect(await service.get(first!.id)).toMatchObject({ source: 'mirror', mirror: { syncDirection: 'both' } });
      expect(await repositories.byKey('primary')).toMatchObject({ syncDirection: 'both' });
    });

    it('refuses a sync setting on a first space kept by Hexis, as on any space that is not a mirror', async () => {
      firstSource = 'managed';
      const { service } = build();
      const [first] = await service.list('knowledge');
      await expect(service.update(first!.id, { syncDirection: 'both' })).rejects.toMatchObject({ payload: { kind: 'space-not-a-mirror' } });
      expect(await service.get(first!.id)).toMatchObject({ source: 'hexis', mirror: null });
    });

    it('is reused by a mirror of its own address: the new space is another folder of the first repository', async () => {
      const { service, repositories } = build();
      await service.seedFirstSpaces();
      const space = await service.create({ app: 'knowledge', name: 'Again', mirror: { url: FIRST_URL, folder: 'Guides' } });
      expect(space).toMatchObject({ source: 'mirror', repositoryKey: 'primary', folder: 'Guides' });
      expect((await repositories.list()).filter((r) => r.url === FIRST_URL)).toHaveLength(1);
    });

    it('keeps its key: a repository named primary is refused', async () => {
      const { repositories } = build();
      await expect(repositories.create({ key: 'primary', source: 'managed', defaultBranch: 'main' })).rejects.toMatchObject({ payload: { kind: 'repository-primary-reserved' } });
      await expect(repositories.create({ key: 'primary', source: 'external', url: FIRST_URL, defaultBranch: 'main' })).rejects.toMatchObject({ payload: { kind: 'repository-primary-reserved' } });
    });
  });

  describe('a space kept by Hexis', () => {
    it('gets a repository of its own, and every server-worker is told', async () => {
      const { service, registry, directory, kb } = build();
      await service.seedFirstSpaces();
      const space = await service.create({ app: 'knowledge', name: 'Team Handbook', creatorEmail: 'mira@example.com' });
      expect(space).toMatchObject({
        name: 'Team Handbook',
        source: 'hexis',
        repositoryKey: 'team-handbook',
        defaultBranch: '~team-handbook~main',
        folder: '',
        mirror: null,
      });
      // A first space is read on the deployment's own default branch.
      expect((await service.list('knowledge')).find((s) => s.repositoryKey === 'primary')?.defaultBranch).toBe('~primary~main');
      // The repository starts empty. Its first owner is a rule on the top of
      // the space, named by address, and said to the access model once saved.
      expect(ensureManagedRepository).toHaveBeenCalledWith('team-handbook', 'main');
      expect(grantOwner.mock.calls.map(([spaceId, creator]) => [spaceId, creator])).toEqual([
        [space.id, { userId: null, email: 'mira@example.com' }],
      ]);
      expect(ownerGranted.mock.calls).toEqual([[space.id]]);
      expect(registry.otherKeys()).toEqual(['team-handbook']);
      expect(registry.urlOf('team-handbook')).toBe('/managed/team-handbook.git');
      expect(kb.isDefaultBranch('~team-handbook~main')).toBe(true);
      expect(directory.resolve('main', 'Team Handbook/intro.md')).toMatchObject({
        repositoryKey: 'team-handbook',
        branch: '~team-handbook~main',
        path: 'intro.md',
      });
    });

    it('gets another key when the one its name makes is taken', async () => {
      const { service, repositories } = build();
      await repositories.create({ key: 'notes', source: 'managed', defaultBranch: 'main' });
      const space = await service.create({ app: 'knowledge', name: 'Notes' });
      expect(space.repositoryKey).toBe('notes-2');
      // Made by nobody: there is no owner to name.
      expect(grantOwner).not.toHaveBeenCalled();
      expect(ownerGranted).not.toHaveBeenCalled();
    });

    it('is not made when its owner cannot be written: the space and the rule land together or not at all', async () => {
      const { service } = build();
      grantOwner.mockRejectedValueOnce(new Error('the rules could not be written'));
      await expect(service.create({ app: 'knowledge', name: 'Orphan', creatorEmail: 'mira@example.com' })).rejects.toThrow(
        'the rules could not be written',
      );
      expect((await service.list('knowledge')).map((s) => s.name)).not.toContain('Orphan');
      expect(ownerGranted).not.toHaveBeenCalled();
    });

    it('cannot take the name of a file or folder the first repository still has, nor of another space', async () => {
      const { service } = build();
      await service.seedFirstSpaces();
      for (const name of ['Data', 'agents', 'roles.yaml', 'KnowledgeBase', 'Nodes']) {
        await expect(service.create({ app: 'knowledge', name })).rejects.toBeInstanceOf(SpaceRefusedError);
      }
      expect(ensureManagedRepository).not.toHaveBeenCalled();
    });
  });

  describe('a mirror', () => {
    const mirror = { url: 'https://github.com/acme/docs.git', token: 'tok-1' };

    it('is checked with the host, and keeps its token encrypted', async () => {
      const { service, registry, repositories } = build();
      const space = await service.create({ app: 'knowledge', name: 'Docs', mirror });
      expect(checkConnection).toHaveBeenCalledWith({ url: mirror.url, token: 'tok-1', username: 'x-access-token' });
      expect(space).toMatchObject({
        source: 'mirror',
        repositoryKey: 'docs',
        folder: '',
        mirror: { url: mirror.url, branch: 'main', hasToken: true, syncDirection: 'hexis', crMirror: null },
      });
      expect(JSON.stringify(space)).not.toContain('tok-1');
      expect((await repositories.byKey('docs'))!.credentialSealed).toBe('sealed:tok-1');
      expect(registry.credentialsOf('docs').token()).toBe('tok-1');
    });

    it('mirrors the branch asked for, and a folder of the repository', async () => {
      const { service, directory } = build();
      const space = await service.create({ app: 'skills', name: 'Team Skills', mirror: { ...mirror, branch: 'release', folder: '/skills/team/' } });
      expect(space).toMatchObject({ folder: 'skills/team', mirror: { branch: 'release' } });
      expect(directory.resolve('main', 'Team Skills/pdf/SKILL.md')).toMatchObject({ branch: '~docs~release', path: 'skills/team/pdf/SKILL.md' });
    });

    it('is refused when the host lets Hexis read but not push', async () => {
      host = { outcome: 'read-only', error: 'The token cannot push.' };
      const { service, repositories } = build();
      await expect(service.create({ app: 'knowledge', name: 'Docs', mirror })).rejects.toMatchObject({ payload: { kind: 'repository-read-only' } });
      expect(await repositories.byKey('docs')).toBeNull();
    });

    it('is refused when the host rejects the address or the token, a branch it does not have, or a bad address', async () => {
      const { service } = build();
      host = { outcome: 'rejected', error: 'The host rejected the credentials.' };
      await expect(service.create({ app: 'knowledge', name: 'Docs', mirror })).rejects.toMatchObject({ payload: { kind: 'repository-rejected' } });
      host = { outcome: 'connected', branches: ['main'], defaultBranch: 'main', empty: false };
      await expect(service.create({ app: 'knowledge', name: 'Docs', mirror: { ...mirror, branch: 'nope' } })).rejects.toMatchObject({
        payload: { kind: 'repository-branch-unknown' },
      });
      await expect(service.create({ app: 'knowledge', name: 'Docs', mirror: { ...mirror, url: 'http://10.0.0.1/x.git' } })).rejects.toMatchObject({
        payload: { kind: 'repository-address-invalid' },
      });
      await expect(service.create({ app: 'knowledge', name: 'Docs', mirror: { url: mirror.url } })).rejects.toMatchObject({
        payload: { kind: 'repository-token-missing' },
      });
      // No refused request left a space behind: only the first ones are there.
      expect((await service.list()).map((s) => s.repositoryKey)).toEqual(['primary', 'primary', 'primary']);
    });

    it('needs no token for a repository the deployment\'s own connection reaches, and stores none', async () => {
      connection = { token: 'app-token', reaches: [{ fullName: 'acme/docs', url: mirror.url }] };
      const { service, repositories } = build();
      const space = await service.create({ app: 'knowledge', name: 'Docs', mirror: { url: mirror.url } });
      // Checked with the connection's token, which is not kept: it renews itself.
      expect(checkConnection).toHaveBeenCalledWith({ url: mirror.url, token: 'app-token', username: 'x-access-token' });
      expect(space.mirror).toMatchObject({ url: mirror.url, hasToken: false, usesConnection: true });
      expect((await repositories.byKey('docs'))?.credentialSealed).toBeNull();
      // A repository the connection does not reach still needs a token.
      await expect(
        service.create({ app: 'knowledge', name: 'Other', mirror: { url: 'https://github.com/acme/other.git' } }),
      ).rejects.toMatchObject({ payload: { kind: 'repository-token-missing' } });
    });

    it('offers the repositories the connection reaches, each with the spaces that already show it', async () => {
      const { service } = build();
      expect(await service.repositoryChoices()).toEqual({ connected: false, repositories: [] });
      connection = {
        token: 'app-token',
        reaches: [
          { fullName: 'acme/docs', url: 'https://github.com/acme/docs.git' },
          { fullName: 'acme/handbook', url: 'https://github.com/acme/handbook.git' },
        ],
      };
      await service.create({ app: 'knowledge', name: 'Guides', mirror: { url: mirror.url, folder: 'guides' } });
      await service.create({ app: 'skills', name: 'Doc skills', mirror: { url: 'https://GitHub.com/acme/docs', folder: 'skills' } });
      expect(await service.repositoryChoices()).toEqual({
        connected: true,
        repositories: [
          { fullName: 'acme/docs', url: 'https://github.com/acme/docs.git', spaces: 2 },
          { fullName: 'acme/handbook', url: 'https://github.com/acme/handbook.git', spaces: 0 },
        ],
      });
    });

    it('says what can be picked inside a repository of the connection, and which folder is a space already', async () => {
      connection = { token: 'app-token', reaches: [{ fullName: 'acme/docs', url: mirror.url }] };
      const { service } = build();
      // Not mirrored yet: every branch, and no folder is a space.
      expect(await service.repositoryChoice('acme/docs', 'release')).toEqual({
        defaultBranch: 'main',
        branch: 'release',
        branches: ['main', 'release'],
        folders: [
          { folder: '', space: null },
          { folder: 'guides', space: null },
          { folder: 'skills', space: null },
        ],
      });
      await service.create({ app: 'knowledge', name: 'Guides', mirror: { url: mirror.url, folder: 'guides' } });
      // Mirrored: on its one branch, and the folder that is a space says which.
      expect(await service.repositoryChoice('acme/docs', 'release')).toEqual({
        defaultBranch: 'main',
        branch: 'main',
        branches: ['main'],
        folders: [
          { folder: '', space: null },
          { folder: 'guides', space: 'Guides' },
          { folder: 'skills', space: null },
        ],
      });
      // A repository the connection does not reach.
      expect(await service.repositoryChoice('acme/other')).toBeNull();
    });

    it('needs the deployment\'s encryption key to store a token', async () => {
      const { service } = build({ seal: false });
      await expect(service.create({ app: 'knowledge', name: 'Docs', mirror })).rejects.toMatchObject({ payload: { kind: 'repository-token-unstorable' } });
      expect(checkConnection).not.toHaveBeenCalled();
    });

    it('starts open to the person who makes it, with a new repository and with one that is known already', async () => {
      const { service } = build();
      const creator = { createdBy: null, creatorEmail: ' Mia@Example.com ' };
      const guides = await service.create({ app: 'knowledge', name: 'Guides', mirror: { ...mirror, folder: 'guides' }, ...creator });
      const skills = await service.create({ app: 'skills', name: 'Team Skills', mirror: { url: mirror.url, folder: 'skills' }, ...creator });
      const calls = grantOwner.mock.calls as unknown as Array<[string, { email: string }]>;
      expect(calls.map(([spaceId, { email }]) => [spaceId, email])).toEqual([[guides.id, 'mia@example.com'], [skills.id, 'mia@example.com']]);
      expect(ownerGranted).toHaveBeenCalledWith(guides.id);
      expect(ownerGranted).toHaveBeenCalledWith(skills.id);
    });

    it('lets two spaces be two folders of one repository, on its one branch', async () => {
      const { service, repositories } = build();
      await service.create({ app: 'knowledge', name: 'Guides', mirror: { ...mirror, folder: 'guides' } });
      checkConnection.mockClear();
      const second = await service.create({ app: 'skills', name: 'Team Skills', mirror: { url: 'https://GitHub.com/acme/docs', folder: 'skills' } });
      expect(second).toMatchObject({ repositoryKey: 'docs', folder: 'skills' });
      expect(checkConnection).not.toHaveBeenCalled();
      expect((await repositories.list()).filter((r) => r.source === 'external')).toHaveLength(1);
      await expect(service.create({ app: 'skills', name: 'Other', mirror: { url: mirror.url, folder: 'other', branch: 'release' } })).rejects.toMatchObject({
        payload: { kind: 'repository-branch-differs' },
      });
      await expect(service.create({ app: 'skills', name: 'Overlap', mirror: { url: mirror.url, folder: 'skills/deep' } })).rejects.toBeInstanceOf(
        SpaceRefusedError,
      );
    });

    it('mirrors change requests only when it syncs both ways', async () => {
      const { service } = build();
      await expect(service.create({ app: 'knowledge', name: 'Docs', mirror: { ...mirror, crMirror: 'github' } })).rejects.toMatchObject({
        payload: { kind: 'cr-mirror-needs-both-ways' },
      });
      const space = await service.create({ app: 'knowledge', name: 'Docs', mirror: { ...mirror, syncDirection: 'both', crMirror: 'github' } });
      expect(space.mirror).toMatchObject({ syncDirection: 'both', crMirror: 'github' });
      // Back to "edited in Hexis": change requests are no longer mirrored.
      expect((await service.update(space.id, { syncDirection: 'hexis' }))!.mirror).toMatchObject({ syncDirection: 'hexis', crMirror: null });
      await expect(service.update(space.id, { crMirror: 'gitlab' })).rejects.toMatchObject({ payload: { kind: 'cr-mirror-needs-both-ways' } });
    });

    it('takes a new token only when the host accepts it', async () => {
      const { service, registry } = build();
      const space = await service.create({ app: 'knowledge', name: 'Docs', mirror });
      host = { outcome: 'rejected', error: 'The host rejected the credentials.' };
      await expect(service.update(space.id, { token: 'tok-bad' })).rejects.toMatchObject({ payload: { kind: 'repository-rejected' } });
      expect(registry.credentialsOf('docs').token()).toBe('tok-1');
      host = { outcome: 'connected', branches: ['main'], defaultBranch: 'main', empty: false };
      await service.update(space.id, { token: 'tok-2' });
      expect(registry.credentialsOf('docs').token()).toBe('tok-2');
    });
  });

  describe('changing and removing', () => {
    it('renames a space; the old name still leads to it', async () => {
      const { service, directory } = build();
      const space = await service.create({ app: 'knowledge', name: 'Docs', mirror: { url: 'https://github.com/acme/docs.git', token: 't' } });
      const renamed = await service.update(space.id, { name: 'Documentation' });
      expect(renamed!.name).toBe('Documentation');
      expect(directory.resolve('main', 'Documentation/a.md')).toMatchObject({ repositoryKey: 'docs', viaFormerName: false });
      expect(directory.resolve('main', 'Docs/a.md')).toMatchObject({ repositoryKey: 'docs', viaFormerName: true });
      await expect(service.update(space.id, { name: 'Data' })).rejects.toMatchObject({ payload: { kind: 'space-name-taken' } });
    });

    it('lets a first space be renamed and get its own folder\'s name back', async () => {
      const { service, directory } = build();
      await service.seedFirstSpaces();
      const knowledge = (await service.list('knowledge'))[0]!;
      await service.update(knowledge.id, { name: 'Knowledge' });
      expect(directory.resolve('main', 'Knowledge/a.md')).toMatchObject({ path: 'KnowledgeBase/a.md' });
      await service.update(knowledge.id, { name: 'KnowledgeBase' });
      expect(directory.resolve('main', 'KnowledgeBase/a.md')).toMatchObject({ path: 'KnowledgeBase/a.md', viaFormerName: false });
    });

    it('takes a description, and shows a space in the other app', async () => {
      const { service } = build();
      const space = await service.create({ app: 'knowledge', name: 'Notes' });
      expect(space.description).toBe('');
      const changed = await service.update(space.id, { description: '  How we work.  ', app: 'skills' });
      expect(changed).toMatchObject({ description: 'How we work.', app: 'skills', name: 'Notes' });
      expect((await service.list('skills')).map((s) => s.name)).toContain('Notes');
      // Left alone when a request does not name it.
      expect(await service.update(space.id, { name: 'Field notes' })).toMatchObject({ description: 'How we work.', app: 'skills' });
      await expect(service.update(space.id, { description: 'x'.repeat(201) })).rejects.toMatchObject({
        payload: { kind: 'space-description-too-long' },
      });
    });

    it('lets a space the deployment was set up with change its app and back', async () => {
      const { service } = build();
      const [first] = await service.list('knowledge');
      expect(await service.update(first!.id, { app: 'skills' })).toMatchObject({ app: 'skills' });
      expect((await service.list('skills')).map((s) => s.id)).toContain(first!.id);
      expect(await service.update(first!.id, { app: 'knowledge' })).toMatchObject({ app: 'knowledge' });
      // Its description is its own to change.
      expect(await service.update(first!.id, { description: 'Everything we know.' })).toMatchObject({ description: 'Everything we know.', app: 'knowledge' });
    });

    it('has no token or sync settings on a space that is not a mirror', async () => {
      const { service } = build();
      const space = await service.create({ app: 'knowledge', name: 'Notes' });
      await expect(service.update(space.id, { syncDirection: 'both' })).rejects.toMatchObject({ payload: { kind: 'space-not-a-mirror' } });
    });

    it('removes a space and keeps its repository', async () => {
      const { service, repositories, directory } = build();
      const space = await service.create({ app: 'knowledge', name: 'Notes' });
      expect(await service.remove(space.id)).toBe(true);
      expect(await service.remove(space.id)).toBe(false);
      expect(await service.get(space.id)).toBeNull();
      expect(await repositories.byKey('notes')).not.toBeNull();
      expect(directory.spaces()).toEqual([]);
      expect(await service.update(space.id, { name: 'X' })).toBeNull();
    });
  });
});

describe('repositoryKeyFromName', () => {
  it('makes a key of lowercase letters, digits and hyphens', () => {
    expect(repositoryKeyFromName('Team Handbook')).toBe('team-handbook');
    expect(repositoryKeyFromName('  Über/Docs (2026)! ')).toBe('uber-docs-2026');
    expect(repositoryKeyFromName('a'.repeat(60))).toBe('a'.repeat(32));
    expect(repositoryKeyFromName('日本語')).toBe('space');
    expect(repositoryKeyFromName('Primary')).toBe('space');
  });
});

describe('normalizedRepositoryUrl', () => {
  it('reads the same repository however its address was typed', () => {
    const same = ['https://github.com/acme/docs.git', 'https://GitHub.com/acme/docs', 'https://github.com/acme/docs/', ' https://github.com/acme/docs.GIT '];
    expect(new Set(same.map(normalizedRepositoryUrl)).size).toBe(1);
    expect(normalizedRepositoryUrl('https://github.com/acme/Docs')).not.toBe(normalizedRepositoryUrl('https://github.com/acme/docs'));
  });
});
