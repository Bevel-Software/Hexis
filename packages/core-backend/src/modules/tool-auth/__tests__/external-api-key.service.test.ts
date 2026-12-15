import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { ExternalApiKeyService } from '../external-api-key.service.js';
import {
  InvalidTokenLabelError,
  TokenNotFoundError,
  TokenStillActiveError,
} from '../external-api-key.errors.js';
import type { Database } from '../../database/index.js';
import { externalApiKeys } from '../../database/index.js';

/**
 * Builds a fake drizzle chain. Every chainable method returns the same
 * chain object, and the chain itself is thenable — so `await db.x().y().z()`
 * resolves to whatever the test queued for this operation. Each call to
 * `db.insert / .select / .update` pops the next result off `queue`.
 *
 * We use this instead of a real Postgres because the service is pure
 * domain logic on top of drizzle; integration coverage of the migration
 * shape lives with the route tests later.
 */
function makeFakeDb(queue: any[]) {
  const calls: Record<string, any[][]> = {
    insert: [],
    select: [],
    update: [],
    delete: [],
    values: [],
    set: [],
    where: [],
    orderBy: [],
    limit: [],
    innerJoin: [],
    from: [],
    returning: [],
  };

  function nextChain() {
    const result = queue.shift();
    const chain: any = {};
    const passthrough = (name: string) =>
      vi.fn((...args: any[]) => {
        calls[name].push(args);
        return chain;
      });
    chain.values = passthrough('values');
    chain.set = passthrough('set');
    chain.where = passthrough('where');
    chain.orderBy = passthrough('orderBy');
    chain.limit = passthrough('limit');
    chain.innerJoin = passthrough('innerJoin');
    chain.from = passthrough('from');
    chain.returning = passthrough('returning');
    chain.then = (onF: any, onR: any) =>
      Promise.resolve(result).then(onF, onR);
    return chain;
  }

  const db = {
    insert: vi.fn((...args: any[]) => {
      calls.insert.push(args);
      return nextChain();
    }),
    select: vi.fn((...args: any[]) => {
      calls.select.push(args);
      return nextChain();
    }),
    update: vi.fn((...args: any[]) => {
      calls.update.push(args);
      return nextChain();
    }),
    delete: vi.fn((...args: any[]) => {
      calls.delete.push(args);
      return nextChain();
    }),
    // Transactions run the callback against the same fake db, so queued
    // results are consumed in order just like a non-transactional call.
    transaction: vi.fn((fn: (tx: any) => Promise<unknown>) => fn(db)),
  } as unknown as Database;

  return { db, calls };
}

function makeRow(overrides: Partial<{
  id: string;
  userId: string;
  tokenHash: string;
  label: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  lastClientName: string | null;
  lastClientVersion: string | null;
}> = {}) {
  return {
    id: overrides.id ?? 'tok-1',
    userId: overrides.userId ?? 'user-1',
    tokenHash: overrides.tokenHash ?? 'hash-1',
    label: overrides.label ?? 'My laptop',
    createdAt: overrides.createdAt ?? new Date('2026-01-01T00:00:00Z'),
    lastUsedAt: overrides.lastUsedAt ?? null,
    revokedAt: overrides.revokedAt ?? null,
    lastClientName: overrides.lastClientName ?? null,
    lastClientVersion: overrides.lastClientVersion ?? null,
  };
}

/**
 * Render a drizzle predicate to SQL text + params, so a test can assert on
 * WHAT was asked of the database even though the fake never evaluates it.
 */
function renderSql(fragment: SQL): { sql: string; params: unknown[] } {
  const q = new PgDialect().sqlToQuery(fragment);
  return { sql: q.sql, params: q.params };
}

function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

// Flush queued microtasks so a fire-and-forget `.catch(...)` runs before
// we assert. The service intentionally does not await its touchLastUsed
// call, so the rejection handler runs in a later microtask.
const flushMicrotasks = () => new Promise<void>((r) => setImmediate(r));

describe('ExternalApiKeyService', () => {
  describe('mint', () => {
    it('generates a bevel_-prefixed token, persists its sha256 hash (never the plaintext), and returns both', async () => {
      const row = makeRow({ id: 'tok-42', label: 'My laptop' });
      const { db, calls } = makeFakeDb([[row]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      const result = await service.mint('user-1', 'My laptop');

      expect(result.plaintext.startsWith('bevel_')).toBe(true);
      // 32 random bytes base64url-encoded => 43 chars after the prefix.
      expect(result.plaintext.length).toBe('bevel_'.length + 43);

      const inserted = calls.values[0][0];
      expect(inserted.userId).toBe('user-1');
      expect(inserted.label).toBe('My laptop');
      expect(inserted.tokenHash).toBe(sha256Hex(result.plaintext));
      // The plaintext must never land in the DB row.
      expect(inserted.tokenHash).not.toBe(result.plaintext);
      expect(inserted).not.toHaveProperty('plaintext');

      expect(result.summary).toEqual({
        id: 'tok-42',
        label: 'My laptop',
        createdAt: row.createdAt.getTime(),
        lastUsedAt: null,
        revokedAt: null,
        revokedBy: null,
        deletedAt: null,
        agentPath: null,
        botUserId: null,
        lastClient: null,
      });
    });

    it('mints a kind that asks for a GitHub-shaped token as prefix plus forty letters and digits', async () => {
      const { db, calls } = makeFakeDb([[makeRow()]]);
      const service = new ExternalApiKeyService(db, 'bevel_', {
        'github-link': { prefix: 'gho_', shape: 'github-token' },
      });

      const result = await service.mint('user-1', 'Claude', { kind: 'github-link' });

      // GitHub's own tokens are alphanumeric after the prefix; a consumer
      // that checks the shape must keep ours.
      expect(result.plaintext).toMatch(/^gho_[A-Za-z0-9]{40}$/);
      expect(service.looksLikeExternalApiKey(result.plaintext)).toBe(true);
      expect(calls.values[0][0].tokenHash).toBe(sha256Hex(result.plaintext));
      // The kind is STORED, not inferred back from the prefix: it is what
      // classifies the key everywhere else.
      expect(calls.values[0][0].kind).toBe('github-link');
    });

    it('trims the label before persisting', async () => {
      const { db, calls } = makeFakeDb([[makeRow()]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await service.mint('user-1', '   spacey   ');

      expect(calls.values[0][0].label).toBe('spacey');
    });

    it('rejects empty/whitespace labels without touching the DB', async () => {
      const { db } = makeFakeDb([]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await expect(service.mint('user-1', '')).rejects.toBeInstanceOf(
        InvalidTokenLabelError,
      );
      await expect(service.mint('user-1', '   \n\t  ')).rejects.toBeInstanceOf(
        InvalidTokenLabelError,
      );
      expect((db as any).insert).not.toHaveBeenCalled();
    });

    it('rejects oversized labels (>200 chars) without touching the DB', async () => {
      const { db } = makeFakeDb([]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await expect(
        service.mint('user-1', 'a'.repeat(201)),
      ).rejects.toBeInstanceOf(InvalidTokenLabelError);
      expect((db as any).insert).not.toHaveBeenCalled();
    });
  });

  describe('verifyAndLoadUser', () => {
    it('returns the owning user when the token hash matches an un-revoked row', async () => {
      const row = {
        tokenId: 'tok-1',
        userId: 'user-7',
        email: 'alice@example.com',
        name: 'Alice',
        avatarUrl: null,
      };
      // Two queued ops: the SELECT for verify, then the UPDATE for the
      // fire-and-forget last_used_at touch.
      const { db } = makeFakeDb([[row], undefined]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      const user = await service.verifyAndLoadUser('bevel_abc123');

      expect(user).toEqual({
        id: 'user-7',
        email: 'alice@example.com',
        name: 'Alice',
        avatarUrl: undefined,
      });
    });

    it('returns null for tokens not carrying the `bevel_` prefix without hitting the DB', async () => {
      const { db } = makeFakeDb([]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      expect(await service.verifyAndLoadUser('eyJhbGciOiJIUzI1NiJ9')).toBeNull();
      expect(await service.verifyAndLoadUser('')).toBeNull();
      expect(await service.verifyAndLoadUser(null as any)).toBeNull();
      expect((db as any).select).not.toHaveBeenCalled();
    });

    it('returns null when no matching un-revoked row exists', async () => {
      const { db } = makeFakeDb([[]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      expect(await service.verifyAndLoadUser('bevel_unknown')).toBeNull();
    });

    it('still resolves with the user even when the last_used_at update fails (fire-and-forget)', async () => {
      const row = {
        tokenId: 'tok-1',
        userId: 'user-7',
        email: 'alice@example.com',
        name: 'Alice',
        avatarUrl: null,
      };
      // Queue: SELECT returns the row; UPDATE rejects.
      const queue: any[] = [[row]];
      const { db } = makeFakeDb(queue);
      // Replace the update chain with one that rejects on await, so the
      // service's fire-and-forget `.catch` handler runs.
      (db as any).update = vi.fn(() => {
        const chain: any = {};
        chain.set = vi.fn().mockReturnValue(chain);
        chain.where = vi.fn().mockReturnValue(chain);
        chain.then = (_onF: any, onR: any) =>
          Promise.resolve().then(() => onR(new Error('connection lost')));
        return chain;
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const service = new ExternalApiKeyService(db, 'bevel_');
      const user = await service.verifyAndLoadUser('bevel_abc');

      expect(user?.id).toBe('user-7');
      await flushMicrotasks();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    /**
     * A key's FIRST use is an agent arriving — what the onboarding waits for
     * — so the owner is told once the stamp has landed, and once only. The
     * first stamp is a CLAIM (`… where last_used_at is null … returning`):
     * the request the database hands the row to announces, a racing one
     * loses the claim, stamps the ordinary way and says nothing, and a key
     * stamped before is touched without a word.
     */
    it("announces a key's first use to its owner once the claim has landed, and never otherwise", async () => {
      const row = { tokenId: 'tok-1', label: 'Laptop', lastUsedAt: null, userId: 'user-7', email: 'a@x.io', name: 'Alice', avatarUrl: null };
      const events = { emit: vi.fn() };
      // The claim's answer is held back, to pin that the announcement waits for it.
      let claimed!: (rows: { id: string }[]) => void;
      const claim = new Promise<{ id: string }[]>((resolve) => (claimed = resolve));
      const first = makeFakeDb([[row], claim]);
      await new ExternalApiKeyService(first.db, 'bevel_', {}, events).verifyAndLoadUser('bevel_abc');
      await flushMicrotasks();
      expect(first.calls.update).toHaveLength(1);
      expect(first.calls.set[0][0]).toHaveProperty('lastUsedAt');
      expect(renderSql(first.calls.where[1][0]).sql).toMatch(/"api_tokens"."id" = \$1 and "api_tokens"."last_used_at" is null/);
      expect(events.emit).not.toHaveBeenCalled();
      claimed([{ id: 'tok-1' }]);
      await flushMicrotasks();
      expect(events.emit).toHaveBeenCalledTimes(1);
      expect(events.emit).toHaveBeenCalledWith({
        kind: 'agent-connected',
        forUserId: 'user-7',
        client: 'Laptop',
        agentKind: 'key',
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      });

      // A racing request lost the claim: the ordinary stamp, and no announcement.
      const lost = makeFakeDb([[row], [], undefined]);
      const lostEvents = { emit: vi.fn() };
      await new ExternalApiKeyService(lost.db, 'bevel_', {}, lostEvents).verifyAndLoadUser('bevel_abc');
      await flushMicrotasks();
      expect(lost.calls.update).toHaveLength(2);
      expect(lostEvents.emit).not.toHaveBeenCalled();

      // A key stamped before: touched, and nobody is told.
      const again = makeFakeDb([[{ ...row, lastUsedAt: new Date('2026-10-07T12:00:00Z') }], undefined]);
      const laterEvents = { emit: vi.fn() };
      await new ExternalApiKeyService(again.db, 'bevel_', {}, laterEvents).verifyAndLoadUser('bevel_abc');
      await flushMicrotasks();
      expect(again.calls.update).toHaveLength(1);
      expect(laterEvents.emit).not.toHaveBeenCalled();
    });

    it('announces nothing when the first stamp could not be written', async () => {
      const row = { tokenId: 'tok-1', label: 'Laptop', lastUsedAt: null, userId: 'user-7', email: 'a@x.io', name: 'Alice', avatarUrl: null };
      let fail!: (err: Error) => void;
      const claim = new Promise<{ id: string }[]>((_resolve, reject) => (fail = reject));
      const { db } = makeFakeDb([[row], claim]);
      const events = { emit: vi.fn() };
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const user = await new ExternalApiKeyService(db, 'bevel_', {}, events).verifyAndLoadUser('bevel_abc');
      expect(user?.id).toBe('user-7');
      fail(new Error('connection lost'));
      await flushMicrotasks();
      expect(events.emit).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  describe('listForUser', () => {
    it('maps DB rows to summaries, newest-first via desc(createdAt)', async () => {
      const rows = [
        makeRow({
          id: 'a',
          createdAt: new Date('2026-03-01T00:00:00Z'),
          lastUsedAt: new Date('2026-03-02T00:00:00Z'),
          lastClientName: 'claude-code',
          lastClientVersion: '2.1.3',
        }),
        makeRow({
          id: 'b',
          revokedAt: new Date('2026-02-15T00:00:00Z'),
          // A version never reported: the name still maps, with no version.
          lastClientName: 'pi',
        }),
      ];
      const { db, calls } = makeFakeDb([rows]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      const summaries = await service.listForUser('user-1');

      expect(summaries).toHaveLength(2);
      expect(summaries[0]).toEqual({
        id: 'a',
        label: rows[0].label,
        createdAt: rows[0].createdAt.getTime(),
        lastUsedAt: rows[0].lastUsedAt!.getTime(),
        revokedAt: null,
        revokedBy: null,
        deletedAt: null,
        agentPath: null,
        botUserId: null,
        lastClient: { name: 'claude-code', version: '2.1.3' },
      });
      expect(summaries[1].revokedAt).toBe(rows[1].revokedAt!.getTime());
      expect(summaries[1].lastClient).toEqual({ name: 'pi', version: null });
      // sanity-check that ordering was requested (we can't introspect the
      // SQL fragment here, but we can confirm the call shape).
      expect(calls.orderBy).toHaveLength(1);
    });
  });

  describe('listForDeployment', () => {
    it('joins the owner onto every key and keeps the row order the DB returned', async () => {
      const aliceKey = makeRow({ id: 'a', userId: 'u-alice', lastUsedAt: new Date('2026-03-02T00:00:00Z') });
      const bobKey = makeRow({ id: 'b', userId: 'u-bob', revokedAt: new Date('2026-02-15T00:00:00Z') });
      const rows = [
        { key: aliceKey, userId: 'u-alice', email: 'alice@example.com', name: 'Alice' },
        { key: bobKey, userId: 'u-bob', email: 'bob@example.com', name: 'Bob' },
      ];
      const { db, calls } = makeFakeDb([rows]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      const summaries = await service.listForDeployment();

      expect(summaries).toEqual([
        {
          id: 'a',
          label: aliceKey.label,
          kind: aliceKey.kind,
          createdAt: aliceKey.createdAt.getTime(),
          lastUsedAt: aliceKey.lastUsedAt!.getTime(),
          revokedAt: null,
          revokedBy: null,
          deletedAt: null,
          agentPath: null,
          botUserId: null,
          lastClient: null,
          user: { id: 'u-alice', email: 'alice@example.com', name: 'Alice' },
        },
        {
          id: 'b',
          label: bobKey.label,
          kind: bobKey.kind,
          createdAt: bobKey.createdAt.getTime(),
          lastUsedAt: null,
          revokedAt: bobKey.revokedAt!.getTime(),
          revokedBy: null,
          deletedAt: null,
          agentPath: null,
          botUserId: null,
          lastClient: null,
          user: { id: 'u-bob', email: 'bob@example.com', name: 'Bob' },
        },
      ]);
      // One join to users, one ordering clause — the grouping order is the
      // DB's job, not a re-sort here.
      expect(calls.innerJoin).toHaveLength(1);
      expect(calls.orderBy).toHaveLength(1);
      // The hash never leaves the service, even for admins.
      expect(JSON.stringify(summaries)).not.toContain('hash-1');
    });
  });

  describe('revokeAny', () => {
    it('revokes without an owner scope when the token was active', async () => {
      const { db, calls } = makeFakeDb([[{ id: 'tok-1' }]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await service.revokeAny('tok-1');

      expect(calls.set[0][0].revokedAt).toBeInstanceOf(Date);
      // Recorded as the admin's doing, so the owner's page can say so.
      expect(calls.set[0][0].revokedBy).toBe('admin');
      expect((db as any).select).not.toHaveBeenCalled();
      // The fake DB ignores predicates, so render the one the UPDATE was
      // given: it must pin the id and the not-yet-revoked state, and must NOT
      // carry a user_id — that scope is what makes this the admin path. The
      // owner path (`revoke`) is checked for the opposite below.
      const where = renderSql(calls.where[0][0]);
      expect(where.sql).toContain('"id" = ');
      expect(where.sql).toContain('"revoked_at" is null');
      expect(where.sql).not.toContain('user_id');
      expect(where.params).toEqual(['tok-1']);
    });

    it('owner-scoped revoke, by contrast, does carry the user_id predicate', async () => {
      const { db, calls } = makeFakeDb([[{ id: 'tok-1' }]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await service.revoke('tok-1', 'user-1');

      const where = renderSql(calls.where[0][0]);
      expect(where.sql).toContain('"user_id" = ');
      expect(where.params).toEqual(['tok-1', 'user-1']);
    });

    it('is idempotent on an already-revoked token', async () => {
      const { db } = makeFakeDb([[], [{ id: 'tok-1' }]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await expect(service.revokeAny('tok-1')).resolves.toBeUndefined();
    });

    it('throws TokenNotFoundError when no such token exists on the deployment', async () => {
      const { db } = makeFakeDb([[], []]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await expect(service.revokeAny('tok-x')).rejects.toBeInstanceOf(TokenNotFoundError);
    });
  });

  describe('revoke', () => {
    it('updates the row and returns silently when the token belongs to the user and was active', async () => {
      // First op: UPDATE returns 1 row.
      const { db, calls } = makeFakeDb([[{ id: 'tok-1' }]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await service.revoke('tok-1', 'user-1');

      const setArgs = calls.set[0][0];
      expect(setArgs.revokedAt).toBeInstanceOf(Date);
      expect(setArgs.revokedBy).toBe('owner');
      // No follow-up SELECT — the UPDATE found a row.
      expect((db as any).select).not.toHaveBeenCalled();
    });

    it('is idempotent on already-revoked tokens: returns silently without throwing', async () => {
      // UPDATE matches 0 rows (because `isNull(revokedAt)` filtered it out),
      // then SELECT confirms the row exists for this user → idempotent path.
      const { db } = makeFakeDb([[], [{ id: 'tok-1' }]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await expect(service.revoke('tok-1', 'user-1')).resolves.toBeUndefined();
    });

    it('throws TokenNotFoundError when the token does not exist or belongs to another user', async () => {
      // UPDATE matches 0 rows, follow-up SELECT also returns empty.
      const { db } = makeFakeDb([[], []]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await expect(service.revoke('tok-x', 'user-1')).rejects.toBeInstanceOf(
        TokenNotFoundError,
      );
    });
  });

  describe('remove', () => {
    it('validates then marks the key deleted — the row stays, for the Audit log', async () => {
      // Queue: SELECT finds a revoked row; then the marking update consumes one.
      const { db, calls } = makeFakeDb([
        [{ revokedAt: new Date('2026-02-01T00:00:00Z') }],
        undefined,
      ]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await service.remove('tok-1', 'user-1');

      // Validation SELECT first, then ONE update of the key row and never a
      // delete: the Audit log's events hang off this row, and a key's owner
      // deleting it must not erase what it did. Only a revoked, not-yet-
      // deleted row of the owner's is marked.
      expect((db as any).select).toHaveBeenCalledTimes(1);
      expect((db as any).delete).not.toHaveBeenCalled();
      expect((db as any).update).toHaveBeenCalledTimes(1);
      expect((db as any).update).toHaveBeenCalledWith(externalApiKeys);
      expect(calls.set[0]![0].deletedAt).toBeInstanceOf(Date);
      const mark = renderSql(calls.where[1]![0]).sql;
      expect(mark).toMatch(/"api_tokens"."user_id" = \$2/);
      expect(mark).toMatch(/"api_tokens"."revoked_at" is not null/);
      expect(mark).toMatch(/"api_tokens"."deleted_at" is null/);
    });

    it('treats an already-deleted key as absent for its owner', async () => {
      // The validation SELECT carries the not-deleted filter, so a deleted
      // row answers nothing — and nothing is marked twice.
      const { db, calls } = makeFakeDb([[]]);
      const service = new ExternalApiKeyService(db, 'bevel_');
      await expect(service.remove('tok-1', 'user-1')).rejects.toBeInstanceOf(TokenNotFoundError);
      expect(renderSql(calls.where[0]![0]).sql).toMatch(/"api_tokens"."deleted_at" is null/);
      expect((db as any).update).not.toHaveBeenCalled();
    });

    it('throws TokenStillActiveError when the token exists but was never disconnected', async () => {
      // SELECT finds the row with a null revokedAt → still active; no delete.
      const { db } = makeFakeDb([[{ revokedAt: null }]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await expect(service.remove('tok-1', 'user-1')).rejects.toBeInstanceOf(
        TokenStillActiveError,
      );
      expect((db as any).delete).not.toHaveBeenCalled();
    });

    it('throws TokenNotFoundError when the token does not exist or belongs to another user', async () => {
      // SELECT returns empty → not found; no delete.
      const { db } = makeFakeDb([[]]);
      const service = new ExternalApiKeyService(db, 'bevel_');

      await expect(service.remove('tok-x', 'user-1')).rejects.toBeInstanceOf(
        TokenNotFoundError,
      );
      expect((db as any).delete).not.toHaveBeenCalled();
    });
  });
});
