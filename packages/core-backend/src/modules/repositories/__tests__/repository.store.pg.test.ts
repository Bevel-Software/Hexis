import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { spaces, nodes, type Database } from '../../database/index.js';
import { DbRepositoryStore, type IRepositoryStore } from '../index.js';

/**
 * The repositories of a deployment, in the `repositories` table. Runs where
 * `TEST_DATABASE_URL` names a server.
 */
describe.skipIf(!PG_ADMIN_URL)('DbRepositoryStore', () => {
  let db: Database;
  let close: () => Promise<void>;
  let store: IRepositoryStore;

  beforeAll(async () => {
    ({ db, close } = await openMigratedScratchDb('repositories'));
    store = new DbRepositoryStore(db);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await close?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('makes the first repository once, however many ask at the same moment', async () => {
    const facts = { source: 'external' as const, url: 'https://git.example/acme/kb.git', defaultBranch: 'main' };
    const made = await Promise.all(Array.from({ length: 8 }, () => store.ensureFirst(facts)));
    expect(new Set(made.map((r) => r.id)).size).toBe(1);
    expect(made[0]).toMatchObject({ key: 'primary', source: 'external', defaultBranch: 'main', url: 'https://git.example/acme/kb.git', syncDirection: 'hexis' });
    expect((await store.list()).map((r) => r.key)).toEqual(['primary']);
  });

  /** The settings are where its address and default branch change: every call writes them over the row. */
  it('writes the facts over the first repository on every call, and keeps one row', async () => {
    const first = await store.ensureFirst({ source: 'external', url: 'https://git.example/acme/kb.git', defaultBranch: 'main' });
    const again = await store.ensureFirst({ source: 'external', url: 'https://git.example/acme/kb.git', defaultBranch: 'trunk' });
    expect(again.id).toBe(first.id);
    expect(again.defaultBranch).toBe('trunk');
    expect((await store.byKey('primary'))!.defaultBranch).toBe('trunk');
    const managed = await store.ensureFirst({ source: 'managed', url: null, defaultBranch: 'trunk' });
    expect(managed).toMatchObject({ id: first.id, source: 'managed', url: null, defaultBranch: 'trunk' });
    expect((await store.list()).filter((r) => r.key === 'primary')).toHaveLength(1);
  });

  it('adds, reads, changes and removes a repository', async () => {
    const made = await store.create({
      key: 'team-docs',
      source: 'external',
      url: 'https://git.example/team/docs.git',
      credentialSealed: 'sealed-token',
      defaultBranch: 'main',
      syncDirection: 'both',
      crMirror: 'gitlab',
    });
    expect(made).toMatchObject({ key: 'team-docs', source: 'external', syncDirection: 'both', crMirror: 'gitlab', lastSyncAt: null });
    expect(await store.byKey('team-docs')).toEqual(made);
    expect(await store.byId(made.id)).toEqual(made);
    expect(await store.byKey('nobody')).toBeNull();

    const changed = await store.update(made.id, { defaultBranch: 'trunk', crMirror: null });
    expect(changed).toMatchObject({ defaultBranch: 'trunk', crMirror: null, url: 'https://git.example/team/docs.git', credentialSealed: 'sealed-token' });
    // Nothing to change answers the row as it is.
    expect(await store.update(made.id, {})).toEqual(changed);
    expect(await store.update('00000000-0000-4000-8000-000000000000', { url: 'x' })).toBeNull();

    // The first repository first, the others by key.
    await store.ensureFirst({ source: 'managed', url: null, defaultBranch: 'main' });
    await store.create({ key: 'archive', source: 'managed', defaultBranch: 'main' });
    expect((await store.list()).map((r) => r.key)).toEqual(['primary', 'archive', 'team-docs']);

    expect(await store.remove(made.id)).toBe(true);
    expect(await store.remove(made.id)).toBe(false);
    expect(await store.byId(made.id)).toBeNull();
  });

  it('records how the last exchange with the remote went', async () => {
    const repo = await store.create({ key: 'synced', source: 'managed', defaultBranch: 'main' });
    await store.recordSync(repo.id, { commit: 'a'.repeat(40) });
    const ok = (await store.byId(repo.id))!;
    expect(ok).toMatchObject({ lastSyncCommit: 'a'.repeat(40), lastSyncError: null });
    expect(ok.lastSyncAt).toBeInstanceOf(Date);
    // A failure keeps the commit the last success reached; the next success clears the error.
    await store.recordSync(repo.id, { error: 'remote refused' });
    expect(await store.byId(repo.id)).toMatchObject({ lastSyncCommit: 'a'.repeat(40), lastSyncError: 'remote refused' });
    await store.recordSync(repo.id, { commit: 'b'.repeat(40) });
    expect(await store.byId(repo.id)).toMatchObject({ lastSyncCommit: 'b'.repeat(40), lastSyncError: null });
  });

  it('refuses a malformed key, a key in use, the first repository\'s own, and an external one with no address', async () => {
    const base = { source: 'managed' as const, defaultBranch: 'main' };
    await expect(store.create({ ...base, key: 'Not A Key' })).rejects.toMatchObject({ status: 400, payload: { kind: 'repository-key-invalid' } });
    await expect(store.create({ ...base, key: 'primary' })).rejects.toMatchObject({ payload: { kind: 'repository-primary-reserved' } });
    await expect(store.create({ key: 'far', source: 'external', defaultBranch: 'main' })).rejects.toMatchObject({ payload: { kind: 'repository-url-missing' } });
    await store.create({ ...base, key: 'twice' });
    await expect(store.create({ ...base, key: 'twice' })).rejects.toMatchObject({ status: 409, payload: { kind: 'repository-key-taken' } });
  });

  it('does not remove the first repository, nor one a space still names', async () => {
    const primary = await store.ensureFirst({ source: 'external', url: 'https://git.example/acme/kb.git', defaultBranch: 'main' });
    await expect(store.remove(primary.id)).rejects.toMatchObject({ payload: { kind: 'repository-primary-reserved' } });

    const used = await store.create({ key: 'used', source: 'managed', defaultBranch: 'main' });
    const [node] = await db.insert(nodes).values({ kind: 'space', name: 'Used' }).returning();
    await db.insert(spaces).values({ id: node.id, app: 'knowledge', name: 'Used', repositoryId: used.id });
    await expect(store.remove(used.id)).rejects.toMatchObject({ status: 409, payload: { kind: 'repository-in-use' } });
    expect(await store.byId(used.id)).not.toBeNull();
  });

  it('takes part in a caller\'s transaction', async () => {
    await expect(
      db.transaction(async (tx) => {
        await store.create({ key: 'undone', source: 'managed', defaultBranch: 'main' }, tx);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await store.byKey('undone')).toBeNull();
  });
});
