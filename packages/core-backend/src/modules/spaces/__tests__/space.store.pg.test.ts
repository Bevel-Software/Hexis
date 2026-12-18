import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { users, type Database } from '../../database/index.js';
import { DbNodeStore, type INodeStore } from '../../nodes/index.js';
import { DbRepositoryStore } from '../../repositories/index.js';
import { DbSpaceStore, type ISpaceStore } from '../index.js';

/**
 * The spaces of a deployment, in the `spaces` table, each with a node of its
 * own. Runs where `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('DbSpaceStore', () => {
  let db: Database;
  let close: () => Promise<void>;
  let nodes: INodeStore;
  let store: ISpaceStore;
  let primaryId: string;
  let otherRepoId: string;
  let annId: string;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('spaces'));
    nodes = new DbNodeStore(db);
    store = new DbSpaceStore(db, nodes);
    const repositories = new DbRepositoryStore(db);
    primaryId = (await repositories.ensureFirst({ source: 'external', url: 'https://git.example.com/acme/kb.git', defaultBranch: 'main' })).id;
    otherRepoId = (await repositories.create({ key: 'other', source: 'managed', defaultBranch: 'main' })).id;
    const [ann] = await db.insert(users).values({ email: 'ann@x.io', emailBidx: 'ann@x.io', name: 'Ann' }).returning({ id: users.id });
    annId = ann.id;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('makes a space together with its own node', async () => {
    const space = await store.create({ app: 'knowledge', name: 'KnowledgeBase', repositoryId: primaryId, folder: 'KnowledgeBase', createdBy: annId });
    expect(space).toMatchObject({ app: 'knowledge', name: 'KnowledgeBase', kind: 'space', folder: 'KnowledgeBase', formerNames: [], deletedAt: null, createdBy: annId });
    // The space is a node of kind `space`, in no space itself.
    expect(await nodes.get(space.id)).toMatchObject({ kind: 'space', name: 'KnowledgeBase', spaceId: null, path: null });
    expect(await store.byId(space.id)).toEqual(space);
  });

  it('lists live spaces by name, of one app or of both', async () => {
    await store.create({ app: 'skills', name: 'Skills', repositoryId: primaryId, folder: 'Skills' });
    await store.create({ app: 'knowledge', name: 'dashboards', repositoryId: primaryId, folder: 'Dashboards' });
    const names = (await store.list()).map((s) => s.name);
    expect(names.indexOf('dashboards')).toBeLessThan(names.indexOf('KnowledgeBase'));
    expect(names.indexOf('KnowledgeBase')).toBeLessThan(names.indexOf('Skills'));
    expect((await store.list({ app: 'skills' })).map((s) => s.name)).toEqual(['Skills']);
  });

  it('refuses the reserved name, a slash, a leading dot, and a personal space with no owner, and leaves nothing behind', async () => {
    for (const name of ['Nodes', 'nodes', 'a/b', '.hidden', '']) {
      await expect(store.create({ app: 'knowledge', name }), name).rejects.toMatchObject({ status: 400, payload: { kind: 'space-name-invalid' } });
    }
    await expect(store.create({ app: 'knowledge', name: 'Mine', kind: 'personal' })).rejects.toMatchObject({ payload: { kind: 'space-owner-missing' } });
    await expect(store.create({ app: 'knowledge', name: 'Loose', folder: 'x' })).rejects.toMatchObject({ payload: { kind: 'space-folder-invalid' } });
    await expect(store.create({ app: 'knowledge', name: 'Odd', repositoryId: primaryId, folder: 'a/../b' })).rejects.toMatchObject({ payload: { kind: 'space-folder-invalid' } });
    expect(await store.byName('Mine')).toBeNull();
  });

  it('refuses a name another live space has, in any case, and makes no node for the refused one', async () => {
    const before = (await store.list({ includeDeleted: true })).length;
    await expect(store.create({ app: 'skills', name: 'knowledgebase' })).rejects.toMatchObject({ status: 409, payload: { kind: 'space-name-taken' } });
    expect((await store.list({ includeDeleted: true })).length).toBe(before);
    // The transaction took the refused space's node with it.
    const orphans = await db.execute(`select count(*)::int as n from nodes where kind = 'space' and id not in (select id from spaces)`);
    expect(orphans.rows[0]).toEqual({ n: 0 });
  });

  it('refuses a folder that overlaps another space of the same repository, and takes it in another repository', async () => {
    const overlap = { status: 409, payload: { kind: 'space-folder-overlaps' } };
    // The same folder, one inside it, one around it, and the whole repository.
    await expect(store.create({ app: 'knowledge', name: 'Same', repositoryId: primaryId, folder: 'KnowledgeBase' })).rejects.toMatchObject(overlap);
    await expect(store.create({ app: 'knowledge', name: 'Inside', repositoryId: primaryId, folder: 'KnowledgeBase/Sales' })).rejects.toMatchObject(overlap);
    await expect(store.create({ app: 'knowledge', name: 'Whole', repositoryId: primaryId, folder: '' })).rejects.toMatchObject(overlap);
    await store.create({ app: 'knowledge', name: 'Deep', repositoryId: primaryId, folder: 'teams/sales/emea' });
    await expect(store.create({ app: 'knowledge', name: 'Around', repositoryId: primaryId, folder: 'teams' })).rejects.toMatchObject(overlap);
    // A folder beside it is free, also one whose name starts the same.
    await store.create({ app: 'knowledge', name: 'Beside', repositoryId: primaryId, folder: 'teams/sales/emea-old' });
    // Another repository has its own folders, and one space can be all of it.
    const whole = await store.create({ app: 'knowledge', name: 'Other', repositoryId: otherRepoId });
    expect(whole.folder).toBe('');
    await expect(store.create({ app: 'knowledge', name: 'Other part', repositoryId: otherRepoId, folder: 'docs' })).rejects.toMatchObject(overlap);
    await expect(store.create({ app: 'knowledge', name: 'Nowhere', repositoryId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ payload: { kind: 'space-repository-unknown' } });
  });

  it('lets one of two spaces made for the same folder at the same moment through', async () => {
    const outcomes = await Promise.allSettled(
      ['Race A', 'Race B', 'Race C', 'Race D'].map((name) => store.create({ app: 'knowledge', name, repositoryId: primaryId, folder: 'raced' })),
    );
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    for (const o of outcomes) {
      if (o.status === 'rejected') expect(o.reason).toMatchObject({ payload: { kind: 'space-folder-overlaps' } });
    }
  });

  it('makes a personal space for its owner, kept in the database only', async () => {
    const mine = await store.create({ app: 'knowledge', name: 'Ann\'s space', kind: 'personal', ownerUserId: annId });
    expect(mine).toMatchObject({ kind: 'personal', ownerUserId: annId, repositoryId: null, folder: '' });
  });

  it('finds a space by its name without case, and by a name it used to have, and says which', async () => {
    const made = await store.create({ app: 'knowledge', name: 'Handbook' });
    expect(await store.byName('handbook')).toEqual({ space: made, viaFormerName: false });

    const renamed = (await store.rename(made.id, 'Company Handbook'))!;
    expect(renamed).toMatchObject({ name: 'Company Handbook', formerNames: ['Handbook'] });
    expect(await store.byName('HANDBOOK')).toEqual({ space: renamed, viaFormerName: true });
    expect(await store.byName('company handbook')).toEqual({ space: renamed, viaFormerName: false });
    // The space's own node follows the name.
    expect((await nodes.get(made.id))!.name).toBe('Company Handbook');

    // A second rename keeps both; renaming back takes the name out of the former ones.
    const third = (await store.rename(made.id, 'Guide'))!;
    expect(third.formerNames).toEqual(['Handbook', 'Company Handbook']);
    const back = (await store.rename(made.id, 'Handbook'))!;
    expect(back).toMatchObject({ name: 'Handbook', formerNames: ['Company Handbook', 'Guide'] });
    // A change of case only leaves no former name.
    expect((await store.rename(made.id, 'HANDBOOK'))!.formerNames).toEqual(['Company Handbook', 'Guide']);

    // A space that has a name now wins over one that used to have it.
    const taker = await store.create({ app: 'knowledge', name: 'Guide' });
    expect(await store.byName('guide')).toEqual({ space: taker, viaFormerName: false });
  });

  it('refuses a rename to a malformed or taken name, and answers null for no space', async () => {
    const space = await store.create({ app: 'knowledge', name: 'Renamed' });
    await expect(store.rename(space.id, 'Nodes')).rejects.toMatchObject({ payload: { kind: 'space-name-invalid' } });
    await expect(store.rename(space.id, 'skills')).rejects.toMatchObject({ status: 409, payload: { kind: 'space-name-taken' } });
    expect((await store.byId(space.id))!.name).toBe('Renamed');
    expect(await store.rename('00000000-0000-4000-8000-000000000000', 'Anything')).toBeNull();
  });

  it('removes a space and its node softly, and frees its name and its folder', async () => {
    const space = await store.create({ app: 'knowledge', name: 'Short lived', repositoryId: primaryId, folder: 'short' });
    expect(await store.softDelete(space.id)).toBe(true);
    expect(await store.softDelete(space.id)).toBe(false);
    expect(await store.byName('Short lived')).toBeNull();
    expect((await store.byId(space.id))!.deletedAt).toBeInstanceOf(Date);
    expect((await nodes.get(space.id))!.deletedAt).toBeInstanceOf(Date);
    expect((await store.list()).map((s) => s.id)).not.toContain(space.id);
    expect((await store.list({ includeDeleted: true })).map((s) => s.id)).toContain(space.id);
    // Removed, it does not rename.
    expect(await store.rename(space.id, 'Back')).toBeNull();

    const again = await store.create({ app: 'knowledge', name: 'short LIVED', repositoryId: primaryId, folder: 'short' });
    expect(again.id).not.toBe(space.id);
  });

  it('deletes a removed space for good, with its own node and every node in it, and leaves a live space alone', async () => {
    const space = await store.create({ app: 'knowledge', name: 'Gone for good' });
    const page = (await nodes.upsertFile({ spaceId: space.id, path: 'Page.md', kind: 'page', name: 'Page', content: 'x' })).node;
    const removedPage = (await nodes.upsertFile({ spaceId: space.id, path: 'Old.md', kind: 'page', name: 'Old', content: 'y' })).node;
    await nodes.softDelete(removedPage.id);

    // Live: nothing goes.
    expect(await store.purge(space.id)).toBe(false);
    expect(await nodes.get(page.id)).not.toBeNull();

    await store.softDelete(space.id);
    expect(await store.purge(space.id)).toBe(true);
    expect(await store.byId(space.id)).toBeNull();
    expect(await nodes.get(space.id)).toBeNull();
    expect(await nodes.get(page.id)).toBeNull();
    expect(await nodes.get(removedPage.id)).toBeNull();
    expect(await store.purge(space.id)).toBe(false);
  });

  it('finds the spaces removed before a moment to the minute, whatever time zone the server keeps', async () => {
    const live = await store.create({ app: 'knowledge', name: 'Still here' });
    const removed = await store.create({ app: 'knowledge', name: 'Just removed' });
    await store.softDelete(removed.id);
    const minute = 60_000;
    // A margin far below any time-zone offset: a date read in the wrong zone lands on the wrong side.
    expect((await store.removedBefore(new Date(Date.now() - minute))).map((s) => s.id)).not.toContain(removed.id);
    const found = (await store.removedBefore(new Date(Date.now() + minute))).map((s) => s.id);
    expect(found).toContain(removed.id);
    expect(found).not.toContain(live.id);
  });
});
