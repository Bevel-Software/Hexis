import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { users, type Database } from '../../database/index.js';
import { PG_TEST_TIMEOUT, PG_ADMIN_URL, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import { BotService, GONE_REASON, GONE_SENTENCE } from '../bot.service.js';
import { BotAddressBook } from '../bot-address-book.js';
import type { BotDefinition, IBotDirectory } from '../index.js';
import { MemorySignalHub } from '../../../__tests__/memory-signal-hub.js';

/**
 * The bots mechanism on a real Postgres: a users row per bot the
 * distribution names (made, renamed, retired, brought back), the "Connect
 * as" choices, "may act as", and what a connection made as a bot acts as on
 * every call. The directory is a stand-in the test edits between calls, as a
 * distribution's files change between requests.
 */

const def = (id: string, over: Partial<BotDefinition> = {}): BotDefinition => ({
  id,
  name: id,
  description: `${id} does things`,
  source: `Agents/${id}.agent`,
  problem: null,
  platformTools: null,
  ...over,
});

function directory() {
  const state = {
    defs: [] as BotDefinition[],
    /** Who may act as which definition, by `source`. */
    writers: new Map<string, Set<string>>(),
    legacy: new Map<string, string>(),
  };
  const dir: IBotDirectory = {
    definitions: async () => state.defs,
    mayActAs: async (email, d) => state.writers.get(d.source)?.has(email) ?? false,
    botIdForAgentPath: async (path) => state.legacy.get(path) ?? null,
  };
  return { state, dir };
}

describe.skipIf(!PG_ADMIN_URL)('bots on a real Postgres', () => {
  let db: Database;
  let closeDb: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ db, close: closeDb } = await openMigratedScratchDb('hexis_bots'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    vi.restoreAllMocks();
    // Unset when the setup itself failed: the scratch databases are still dropped, and that failure is the one shown.
    await closeDb?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const PERSON = { id: '00000000-0000-4000-8000-000000000001', email: 'dana@acme.com' };

  async function rowOf(botId: string) {
    const [row] = await db.select().from(users).where(eq(users.botId, botId));
    return row;
  }

  it('core alone supplies no bot: no row, no choice, and every connection is the person\'s', async () => {
    const service = new BotService(db, { definitions: async () => [], mayActAs: async () => false }, new BotAddressBook());
    await service.load();
    expect(await service.choicesFor(PERSON.email)).toEqual([]);
    expect(await service.resolveConnection(PERSON, { botUserId: null, agentPath: null })).toEqual({ kind: 'myself' });
    expect(await db.select().from(users).where(eq(users.botId, 'anything'))).toEqual([]);
  });

  it('makes a row for a bot the first time it is named, at <id>@agent.hexis, and the address book knows it', async () => {
    const { state, dir } = directory();
    state.defs = [def('release-helper')];
    const book = new BotAddressBook();
    const service = new BotService(db, dir, book);
    await service.load();
    await service.sync();
    const row = await rowOf('release-helper');
    expect(row).toMatchObject({ email: 'release-helper@agent.hexis', name: 'release-helper', botRetiredAt: null, passwordHash: null });
    expect(book.isBot('release-helper@agent.hexis')).toBe(true);
    expect(book.isBot('dana@acme.com')).toBe(false);
  });

  it('offers only the bots the person may act as; one they may only read is not offered and is refused like one that does not exist', async () => {
    const { state, dir } = directory();
    state.defs = [def('coder'), def('mechanic'), def('reader-only')];
    state.writers.set('Agents/coder.agent', new Set([PERSON.email]));
    state.writers.set('Agents/mechanic.agent', new Set([PERSON.email]));
    const service = new BotService(db, dir, new BotAddressBook());
    await service.load();
    const choices = await service.choicesFor(PERSON.email);
    expect(choices.map((c) => c.id)).toEqual(['coder', 'mechanic']);
    expect(choices[0]).toMatchObject({ name: 'coder', description: 'coder does things', address: 'coder@agent.hexis', unavailable: null });
    expect(await service.actAs(PERSON.email, 'reader-only')).toBeNull();
    expect(await service.actAs(PERSON.email, 'nobody')).toBeNull();
    expect(await service.actAs(PERSON.email, 'coder')).toMatchObject({ botId: 'coder', email: 'coder@agent.hexis' });
  });

  it('of two definitions with one id the first listed is the bot, and the later one is skipped: its writer acts as nothing', async () => {
    const { state, dir } = directory();
    const LATER = 'later@acme.com';
    state.defs = [
      def('twin', { name: 'First', source: 'Agents/a/twin.agent' }),
      def('twin', { name: 'Second', source: 'Agents/b/twin.agent', platformTools: ['read_file'] }),
    ];
    state.writers.set('Agents/a/twin.agent', new Set([PERSON.email]));
    state.writers.set('Agents/b/twin.agent', new Set([LATER]));
    const service = new BotService(db, dir, new BotAddressBook());
    await service.load();
    expect(await service.choicesFor(PERSON.email)).toEqual([
      expect.objectContaining({ id: 'twin', name: 'First', unavailable: null }),
    ]);
    const bot = (await service.actAs(PERSON.email, 'twin'))!;
    expect(bot).toMatchObject({ botId: 'twin', name: 'First' });
    expect(await service.resolveConnection(PERSON, { botUserId: bot.id, agentPath: null })).toMatchObject({
      kind: 'bot',
      bot: { id: 'twin', name: 'First' },
      platformTools: null,
    });
    // Who may write only the skipped definition is offered nothing and acts as nothing.
    expect(await service.choicesFor(LATER)).toEqual([]);
    expect(await service.actAs(LATER, 'twin')).toBeNull();
  });

  it('keeps what it read under the directory\'s revision: no listing and no row read until the revision changes', async () => {
    const { state, dir } = directory();
    state.defs = [def('kept')];
    state.writers.set('Agents/kept.agent', new Set([PERSON.email]));
    let revision = 'commit-1';
    const definitions = vi.spyOn(dir, 'definitions');
    const reads = { count: 0 };
    const counted = new Proxy(db, {
      get(target, key) {
        if (key === 'select') reads.count += 1;
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const service = new BotService(db, { ...dir, definitions: dir.definitions, revision: async () => revision }, new BotAddressBook(), undefined, counted);
    await service.load();
    const bot = (await service.actAs(PERSON.email, 'kept'))!;
    const choice = { botUserId: bot.id, agentPath: null };
    definitions.mockClear();
    reads.count = 0;

    // Same revision: answered from what was read, and who may act is still asked every call.
    state.defs = [def('kept', { problem: 'its frontmatter does not parse' })];
    expect(await service.resolveConnection(PERSON, choice)).toMatchObject({ kind: 'bot' });
    expect(await service.choicesFor(PERSON.email)).toHaveLength(1);
    state.writers.set('Agents/kept.agent', new Set());
    expect(await service.resolveConnection(PERSON, choice)).toMatchObject({ kind: 'unavailable', sentence: GONE_SENTENCE });
    expect(definitions).not.toHaveBeenCalled();
    expect(reads.count).toBe(0);

    // Another revision: read again, once.
    state.writers.set('Agents/kept.agent', new Set([PERSON.email]));
    revision = 'commit-2';
    expect(await service.resolveConnection(PERSON, choice)).toMatchObject({
      kind: 'unavailable',
      reason: 'cannot be used: its frontmatter does not parse',
    });
    expect(await service.resolveConnection(PERSON, choice)).toMatchObject({ kind: 'unavailable' });
    expect(definitions).toHaveBeenCalledTimes(1);
  });

  it('a worker answering from kept definitions still sees a row another worker changed', async () => {
    const { state, dir } = directory();
    // Each worker is told its own revision: B stays at the first one
    // throughout, so it never lists again and only the signal can tell it.
    const revisionA = { value: 'commit-1' };
    state.defs = [def('shared')];
    state.writers.set('Agents/shared.agent', new Set([PERSON.email]));
    const hub = new MemorySignalHub();
    const workerA = new BotService(db, { ...dir, revision: async () => revisionA.value }, new BotAddressBook(), hub.join('a'));
    const dirB: IBotDirectory = { ...dir, definitions: dir.definitions, revision: async () => 'commit-1' };
    const listedByB = vi.spyOn(dirB, 'definitions');
    const workerB = new BotService(db, dirB, new BotAddressBook(), hub.join('b'));
    await workerA.load();
    await workerB.load();
    const bot = (await workerB.actAs(PERSON.email, 'shared'))!;
    const choice = { botUserId: bot.id, agentPath: null };
    expect(await workerB.resolveConnection(PERSON, choice)).toMatchObject({ kind: 'bot' });
    listedByB.mockClear();

    // A commit removes the bot; worker A sees it and retires the row.
    state.defs = [];
    revisionA.value = 'commit-2';
    expect(await workerA.actAs(PERSON.email, 'shared')).toBeNull();
    await hub.settled();
    expect(await workerB.resolveConnection(PERSON, choice)).toMatchObject({ kind: 'unavailable', sentence: GONE_SENTENCE });
    expect(listedByB).not.toHaveBeenCalled();
  });

  it('a connection made as a bot acts as the bot, re-checked on every call: losing write, deletion and invalidity stop it, never falling back', async () => {
    const { state, dir } = directory();
    state.defs = [def('ops', { platformTools: ['read_file'] })];
    state.writers.set('Agents/ops.agent', new Set([PERSON.email]));
    const service = new BotService(db, dir, new BotAddressBook());
    await service.load();
    const bot = (await service.actAs(PERSON.email, 'ops'))!;
    const choice = { botUserId: bot.id, agentPath: null };

    expect(await service.resolveConnection(PERSON, choice)).toEqual({
      kind: 'bot',
      actor: { id: bot.id, email: 'ops@agent.hexis' },
      madeBy: PERSON,
      bot: { id: 'ops', name: 'ops' },
      platformTools: ['read_file'],
    });

    // The person loses write on the definition: the next call stops, with one sentence.
    state.writers.set('Agents/ops.agent', new Set());
    expect(await service.resolveConnection(PERSON, choice)).toEqual({
      kind: 'unavailable',
      bot: { id: bot.id, name: 'a bot' },
      sentence: GONE_SENTENCE,
      reason: GONE_REASON,
    });

    // Write comes back; then the definition becomes invalid: says why.
    state.writers.set('Agents/ops.agent', new Set([PERSON.email]));
    state.defs = [def('ops', { problem: 'its frontmatter does not parse' })];
    expect(await service.resolveConnection(PERSON, choice)).toMatchObject({
      kind: 'unavailable',
      reason: 'cannot be used: its frontmatter does not parse',
    });

    // Deleted: the same sentence as "you may no longer act as it", disclosing neither.
    state.defs = [];
    expect(await service.resolveConnection(PERSON, choice)).toMatchObject({ kind: 'unavailable', sentence: GONE_SENTENCE });
  });

  it('tells a maker who may no longer act as a bot nothing of it, not even the name it was given since', async () => {
    const { state, dir } = directory();
    state.defs = [def('quiet', { name: 'Quiet' })];
    state.writers.set('Agents/quiet.agent', new Set([PERSON.email]));
    const service = new BotService(db, dir, new BotAddressBook());
    await service.load();
    const bot = (await service.actAs(PERSON.email, 'quiet'))!;
    // Renamed, and the maker loses write on what defines it.
    state.defs = [def('quiet', { name: 'Payroll Exporter' })];
    state.writers.set('Agents/quiet.agent', new Set());
    const resolved = await service.resolveConnection(PERSON, { botUserId: bot.id, agentPath: null });
    expect(resolved).toEqual({ kind: 'unavailable', bot: { id: bot.id, name: 'a bot' }, sentence: GONE_SENTENCE, reason: GONE_REASON });
    expect(JSON.stringify(resolved)).not.toMatch(/Payroll|Quiet|quiet/);
  });

  it('a list of connections is judged against one look at the bots, and one that cannot be judged does not sink the rest', async () => {
    const { state, dir } = directory();
    state.defs = [def('ops')];
    state.writers.set('Agents/ops.agent', new Set([PERSON.email]));
    const definitions = vi.spyOn(dir, 'definitions');
    const failing: IBotDirectory = {
      ...dir,
      definitions: dir.definitions,
      mayActAs: async (email, d) => {
        if (email === 'broken@acme.com') throw new Error('access tree unreadable');
        return dir.mayActAs(email, d);
      },
    };
    const service = new BotService(db, failing, new BotAddressBook());
    await service.load();
    const bot = (await service.actAs(PERSON.email, 'ops'))!;
    definitions.mockClear();
    const choice = { botUserId: bot.id, agentPath: null };
    const out = await service.resolveConnections([
      { maker: PERSON, choice },
      { maker: { id: 'x', email: 'broken@acme.com' }, choice },
      { maker: PERSON, choice: { botUserId: null, agentPath: null } },
    ]);
    expect(definitions).toHaveBeenCalledTimes(1);
    expect(out[0]).toMatchObject({ kind: 'bot', actor: { id: bot.id } });
    expect(out[1]).toMatchObject({ kind: 'unavailable', reason: 'could not be checked' });
    expect(out[2]).toEqual({ kind: 'myself' });
  });

  it('a removed definition retires the bot, keeping its row; the same id coming back brings the same row back', async () => {
    const { state, dir } = directory();
    state.defs = [def('phoenix')];
    state.writers.set('Agents/phoenix.agent', new Set([PERSON.email]));
    const book = new BotAddressBook();
    const service = new BotService(db, dir, book);
    await service.load();
    await service.sync();
    const first = await rowOf('phoenix');

    state.defs = [];
    await service.sync();
    const retired = await rowOf('phoenix');
    expect(retired!.id).toBe(first!.id);
    expect(retired!.botRetiredAt).not.toBeNull();
    // Still a bot's address: never a person's.
    expect(book.isBot('phoenix@agent.hexis')).toBe(true);
    expect(await service.actAs(PERSON.email, 'phoenix')).toBeNull();
    expect(await service.resolveConnection(PERSON, { botUserId: first!.id, agentPath: null })).toMatchObject({ kind: 'unavailable' });

    state.defs = [def('phoenix', { name: 'Phoenix' })];
    await service.sync();
    const back = await rowOf('phoenix');
    expect(back).toMatchObject({ id: first!.id, botRetiredAt: null, name: 'Phoenix' });
  });

  it('a failed listing retires nothing', async () => {
    const { state, dir } = directory();
    state.defs = [def('steady')];
    const service = new BotService(db, dir, new BotAddressBook());
    await service.load();
    await service.sync();
    state.defs = undefined as never; // the distribution cannot list: definitions() rejects below
    const failing = new BotService(db, { ...dir, definitions: async () => Promise.reject(new Error('repo down')) }, new BotAddressBook());
    await failing.load();
    await expect(failing.sync()).rejects.toThrow('repo down');
    expect((await rowOf('steady'))!.botRetiredAt).toBeNull();
  });

  it('a connection made "as an agent" before bots acts as the bot its path maps to, and loads nothing when none does', async () => {
    const { state, dir } = directory();
    state.defs = [def('legacy-bot')];
    state.writers.set('Agents/legacy-bot.agent', new Set([PERSON.email]));
    state.legacy.set('Agents/legacy-bot.agent', 'legacy-bot');
    const service = new BotService(db, dir, new BotAddressBook());
    await service.load();
    expect(await service.resolveConnection(PERSON, { botUserId: null, agentPath: 'Agents/legacy-bot.agent' })).toMatchObject({
      kind: 'bot',
      bot: { id: 'legacy-bot' },
    });
    expect(await service.resolveConnection(PERSON, { botUserId: null, agentPath: 'Agents/unmapped.agent' })).toMatchObject({
      kind: 'unavailable',
      sentence: GONE_SENTENCE,
    });
    // Its owner may not write the definition: it stops, saying why.
    state.writers.set('Agents/legacy-bot.agent', new Set());
    expect(await service.resolveConnection(PERSON, { botUserId: null, agentPath: 'Agents/legacy-bot.agent' })).toMatchObject({
      kind: 'unavailable',
    });
  });

  it('takes up a row another process made since it last looked, at <id>@agent.hexis', async () => {
    const { state, dir } = directory();
    state.defs = [def('elsewhere')];
    const book = new BotAddressBook();
    const here = new BotService(db, dir, book);
    await here.load();
    await new BotService(db, dir, new BotAddressBook()).sync();
    expect(book.isBot('elsewhere@agent.hexis')).toBe(false);
    await here.sync();
    expect(book.isBot('elsewhere@agent.hexis')).toBe(true);
    const rows = await db.select().from(users).where(eq(users.botId, 'elsewhere'));
    expect(rows.map((r) => r.email)).toEqual(['elsewhere@agent.hexis']);
  });

  it('a bot may act as another bot under the rule a person follows', async () => {
    const { state, dir } = directory();
    state.defs = [def('lead'), def('helper'), def('locked')];
    state.writers.set('Agents/helper.agent', new Set(['lead@agent.hexis']));
    const service = new BotService(db, dir, new BotAddressBook());
    await service.load();
    expect(await service.actAs('lead@agent.hexis', 'helper')).toMatchObject({ botId: 'helper' });
    expect(await service.actAs('lead@agent.hexis', 'locked')).toBeNull();
  });

  it('a person at the bot\'s address keeps it: the bot gets no row and says why', async () => {
    await db.insert(users).values({ email: 'clash@agent.hexis', emailBidx: 'clash@agent.hexis', name: 'A person' });
    const { state, dir } = directory();
    state.defs = [def('clash')];
    state.writers.set('Agents/clash.agent', new Set([PERSON.email]));
    const service = new BotService(db, dir, new BotAddressBook());
    await service.load();
    expect(await service.choicesFor(PERSON.email)).toEqual([
      expect.objectContaining({ id: 'clash', unavailable: 'its address belongs to a person' }),
    ]);
    expect(await service.actAs(PERSON.email, 'clash')).toBeNull();
  });

  // Several server-workers each keep a copy of the rows and an address book.
  // A row made on one is read again on the others without their syncing, so
  // a bot is a bot on every worker, never a person on the ones that did not make it.
  it('a bot made on one server-worker is a bot on the others', async () => {
    const { state, dir } = directory();
    const hub = new MemorySignalHub();
    const bookA = new BotAddressBook();
    const bookB = new BotAddressBook();
    const workerA = new BotService(db, dir, bookA, hub.join('a'));
    const workerB = new BotService(db, dir, bookB, hub.join('b'));
    await workerA.load();
    await workerB.load();
    expect(bookB.isBot('cross-worker@agent.hexis')).toBe(false);

    state.defs = [def('cross-worker')];
    await workerA.sync();
    await hub.settled();
    expect(bookB.isBot('cross-worker@agent.hexis')).toBe(true);
  });

  it('a sync that throws part-way still tells the other workers what it made', async () => {
    const { state, dir } = directory();
    state.defs = [def('pub-gone')];
    await new BotService(db, dir, new BotAddressBook()).sync();
    // Every write after the first insert fails: the retirement below throws.
    const updatesFail = new Proxy(db, {
      get(target, key) {
        if (key === 'update') return () => { throw new Error('connection lost'); };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const hub = new MemorySignalHub();
    const bookB = new BotAddressBook();
    const workerA = new BotService(updatesFail, dir, new BotAddressBook(), hub.join('a'));
    const workerB = new BotService(db, dir, bookB, hub.join('b'));
    await workerA.load();
    await workerB.load();

    state.defs = [def('pub-new')];
    await expect(workerA.sync()).rejects.toThrow('connection lost');
    await hub.settled();
    expect(bookB.isBot('pub-new@agent.hexis')).toBe(true);
  });

  // A read another worker's change asked for can begin before this worker's
  // own sync makes a row and answer after it. It must not put its older
  // answer over the sync's: the new bot would be judged as a person here.
  it('a read that began before a sync made a row does not take the row out of the address book', async () => {
    const { state, dir } = directory();
    const book = new BotAddressBook();
    // The first read of the rows waits until the test lets it go.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    const slowFirstRead = new Proxy(db, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== 'select') return typeof value === 'function' ? value.bind(target) : value;
        return (...args: unknown[]) => {
          const query = (value as (...a: unknown[]) => unknown).apply(target, args);
          reads += 1;
          if (reads !== 1) return query;
          return { from: (table: unknown) => ({ where: async (cond: unknown) => {
            const rows = await (query as { from: (t: unknown) => { where: (c: unknown) => Promise<unknown[]> } }).from(table).where(cond);
            await held;
            return rows;
          } }) };
        };
      },
    });
    const service = new BotService(db, dir, book, undefined, slowFirstRead);
    const olderRead = service.load();
    state.defs = [def('raced')];
    const sync = service.sync();
    // Time for a sync that does not wait its turn to make the row first.
    await Promise.race([sync, new Promise((resolve) => setTimeout(resolve, 1_000))]);
    release();
    await Promise.all([olderRead, sync]);
    expect(book.isBot('raced@agent.hexis')).toBe(true);
  });

  // Two syncs at once: the first listed while the bot was still defined and
  // answers late; the second lists after its removal. The older listing must
  // not be reconciled last, or the retired bot comes back.
  it('an older, slower listing does not bring back a bot a newer listing retired', async () => {
    const { state, dir } = directory();
    state.defs = [def('revived')];
    await new BotService(db, dir, new BotAddressBook()).sync();

    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let listings = 0;
    const slowFirstListing: IBotDirectory = {
      ...dir,
      definitions: async () => {
        listings += 1;
        if (listings !== 1) return [];
        await held;
        return [def('revived')];
      },
    };
    const service = new BotService(db, slowFirstListing, new BotAddressBook());
    await service.load();
    const older = service.sync();
    const newer = service.sync();
    // Time for a newer sync that does not wait its turn to retire the row first.
    await Promise.race([newer, new Promise((resolve) => setTimeout(resolve, 1_000))]);
    release();
    await Promise.all([older, newer]);
    expect((await rowOf('revived'))!.botRetiredAt).not.toBeNull();
  });

  it('reads the rows through the handle it is given for reading, so a stalled read fails within its limit', async () => {
    const stalled = {
      select: () => { throw new Error('canceling statement due to statement timeout'); },
    } as unknown as Database;
    const service = new BotService(db, directory().dir, new BotAddressBook(), undefined, stalled);
    await expect(service.load()).rejects.toThrow('statement timeout');
  });
});
