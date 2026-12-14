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

  /** The row is the truth once it is there: what the former settings say later is not written over it. */
  it('leaves a first repository that is there as it is', async () => {
    const first = await store.ensureFirst({ source: 'external', url: 'https://git.example/acme/kb.git', defaultBranch: 'main' });
    const again = await store.ensureFirst({ source: 'external', url: 'https://git.example/other/kb.git', defaultBranch: 'trunk' });
    expect(again).toEqual(first);
    const managed = await store.ensureFirst({ source: 'managed', url: null, defaultBranch: 'trunk' });
    expect(managed).toEqual(first);
    expect(await store.byKey('primary')).toEqual(first);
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

/**
 * `ensureFirst` on a database of its own per test: the first repository's
 * row is made once, left as it is after, and takes a token once.
 */
describe.skipIf(!PG_ADMIN_URL)('DbRepositoryStore.ensureFirst', () => {
  const closes: Array<() => Promise<void>> = [];
  afterAll(async () => {
    for (const close of closes.splice(0)) await close();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const fresh = async (): Promise<IRepositoryStore> => {
    const { db, close } = await openMigratedScratchDb('first_repository');
    closes.push(close);
    return new DbRepositoryStore(db);
  };
  const HOST = 'https://git.example/acme/kb.git';

  it('makes a managed row for a new deployment: no address, no token, no username', async () => {
    const store = await fresh();
    const made = await store.ensureFirst({ source: 'managed', url: null, defaultBranch: 'main' });
    expect(made).toMatchObject({ key: 'primary', source: 'managed', url: null, credentialSealed: null, username: null, defaultBranch: 'main' });
    expect(await store.list()).toEqual([made]);
  }, PG_TEST_TIMEOUT);

  it('makes an external row with its sealed token and username', async () => {
    const store = await fresh();
    const made = await store.ensureFirst({ source: 'external', url: HOST, defaultBranch: 'trunk', credentialSealed: 'sealed-a', username: 'deploy-bot' });
    expect(made).toMatchObject({ key: 'primary', source: 'external', url: HOST, defaultBranch: 'trunk', credentialSealed: 'sealed-a', username: 'deploy-bot' });
  }, PG_TEST_TIMEOUT);

  it('copies a token into an external row that has none, once, and nothing else of the facts', async () => {
    const store = await fresh();
    const before = await store.ensureFirst({ source: 'external', url: HOST, defaultBranch: 'main' });
    expect(before.credentialSealed).toBeNull();
    const copied = await store.ensureFirst({
      source: 'external', url: 'https://git.example/other/kb.git', defaultBranch: 'trunk', credentialSealed: 'sealed-a', username: 'deploy-bot',
    });
    expect(copied).toMatchObject({ id: before.id, url: HOST, defaultBranch: 'main', credentialSealed: 'sealed-a', username: 'deploy-bot' });
    // Once: a later token is not taken.
    const later = await store.ensureFirst({ source: 'external', url: HOST, defaultBranch: 'main', credentialSealed: 'sealed-b', username: 'other-bot' });
    expect(later).toMatchObject({ credentialSealed: 'sealed-a', username: 'deploy-bot' });
  }, PG_TEST_TIMEOUT);

  it('never gives a row that has a token another one', async () => {
    const store = await fresh();
    await store.ensureFirst({ source: 'external', url: HOST, defaultBranch: 'main', credentialSealed: 'sealed-a', username: 'deploy-bot' });
    const again = await store.ensureFirst({ source: 'external', url: HOST, defaultBranch: 'main', credentialSealed: 'sealed-b', username: 'other-bot' });
    expect(again).toMatchObject({ credentialSealed: 'sealed-a', username: 'deploy-bot' });
  }, PG_TEST_TIMEOUT);

  it('gives a managed row no token', async () => {
    const store = await fresh();
    await store.ensureFirst({ source: 'managed', url: null, defaultBranch: 'main' });
    const again = await store.ensureFirst({ source: 'external', url: HOST, defaultBranch: 'main', credentialSealed: 'sealed-a', username: 'deploy-bot' });
    expect(again).toMatchObject({ source: 'managed', url: null, credentialSealed: null, username: null });
  }, PG_TEST_TIMEOUT);

  it('makes one row for several callers at once, each answered that row', async () => {
    const store = await fresh();
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        store.ensureFirst({ source: 'external', url: HOST, defaultBranch: 'main', credentialSealed: `sealed-${i}`, username: `bot-${i}` }),
      ),
    );
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0].credentialSealed).toMatch(/^sealed-\d$/);
    expect((await store.list()).map((r) => r.key)).toEqual(['primary']);
  }, PG_TEST_TIMEOUT);

  it('copies one token into a row without one when several callers bring different ones at once', async () => {
    const store = await fresh();
    await store.ensureFirst({ source: 'external', url: HOST, defaultBranch: 'main' });
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        store.ensureFirst({ source: 'external', url: HOST, defaultBranch: 'main', credentialSealed: `sealed-${i}`, username: `bot-${i}` }),
      ),
    );
    const kept = await store.byKey('primary');
    expect(kept!.credentialSealed).toMatch(/^sealed-(\d)$/);
    // Token and username come from the same caller.
    expect(kept!.username).toBe(`bot-${kept!.credentialSealed!.slice('sealed-'.length)}`);
    for (const answer of answers) expect(answer).toEqual(kept);
  }, PG_TEST_TIMEOUT);
});
