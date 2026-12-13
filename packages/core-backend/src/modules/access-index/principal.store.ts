import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../database/index.js';
import { accessGrants, principalMembers, principals } from '../database/index.js';
import { canonicalEmail } from '../../shared/email-identity.js';
import type { IPrincipalStore, PrincipalKey, PrincipalKind, PrincipalRecord } from './access-index.contract.js';

/** The columns a principal is read as. The blind index is left out: it is good for nothing outside SQL. */
const COLUMNS = {
  id: principals.id,
  kind: principals.kind,
  name: principals.name,
  email: principals.email,
  userId: principals.userId,
};

const PEOPLE_PER_STATEMENT = 500;

/** The principals and group memberships of the access index, in `principals` and `principal_members`. */
export class DbPrincipalStore implements IPrincipalStore {
  constructor(private readonly db: DbExecutor) {}

  async ensure(key: PrincipalKey, tx?: DbExecutor): Promise<PrincipalRecord> {
    const q = tx ?? this.db;
    // The unique index decides between two callers: one inserts, the other's
    // insert does nothing, and both read the one row.
    if (key.kind === 'person') {
      const email = canonicalEmail(key.email);
      // Keyed by the blind index: the email column is randomized ciphertext.
      await q
        .insert(principals)
        .values({ kind: 'person', email, emailBidx: email })
        .onConflictDoNothing({ target: principals.emailBidx, where: sql`kind = 'person'` });
    } else {
      await q
        .insert(principals)
        .values({ kind: key.kind, name: nameOf(key) })
        .onConflictDoNothing({ target: [principals.kind, principals.name], where: sql`name is not null` });
    }
    const [row] = await q.select(COLUMNS).from(principals).where(matching(key)).limit(1);
    if (!row) throw new Error('a principal has no row after it was ensured');
    return toRecord(row);
  }

  async byId(id: string): Promise<PrincipalRecord | null> {
    const [row] = await this.db.select(COLUMNS).from(principals).where(eq(principals.id, id)).limit(1);
    return row ? toRecord(row) : null;
  }

  async find(key: PrincipalKey, tx?: DbExecutor): Promise<PrincipalRecord | null> {
    const [row] = await (tx ?? this.db).select(COLUMNS).from(principals).where(matching(key)).limit(1);
    return row ? toRecord(row) : null;
  }

  async ensurePeople(emails: readonly string[], tx?: DbExecutor): Promise<string[]> {
    const q = tx ?? this.db;
    const wanted = [...new Set(emails.map(canonicalEmail))];
    const ids: string[] = [];
    // In parts: a directory group can hold more people than one statement takes parameters.
    for (let from = 0; from < wanted.length; from += PEOPLE_PER_STATEMENT) {
      const part = wanted.slice(from, from + PEOPLE_PER_STATEMENT);
      await q
        .insert(principals)
        .values(part.map((email) => ({ kind: 'person', email, emailBidx: email })))
        .onConflictDoNothing({ target: principals.emailBidx, where: sql`kind = 'person'` });
      const rows = await q
        .select({ id: principals.id })
        .from(principals)
        .where(and(eq(principals.kind, 'person'), inArray(principals.emailBidx, part)));
      for (const row of rows) ids.push(row.id);
    }
    return ids;
  }

  async ofKind(kind: PrincipalKind, tx?: DbExecutor): Promise<PrincipalRecord[]> {
    const rows = await (tx ?? this.db).select(COLUMNS).from(principals).where(eq(principals.kind, kind)).orderBy(asc(principals.name), asc(principals.id));
    return rows.map(toRecord);
  }

  async remove(principalId: string, tx?: DbExecutor): Promise<void> {
    // Its memberships and the rules that name it go with it: both reference it with a cascade.
    await (tx ?? this.db).delete(principals).where(eq(principals.id, principalId));
  }

  async dropUnusedPeople(tx?: DbExecutor): Promise<void> {
    await (tx ?? this.db).execute(sql`
      delete from ${principals} p
      where p.kind = 'person'
        and not exists (select 1 from ${principalMembers} m where m.member_id = p.id)
        and not exists (select 1 from ${accessGrants} g where g.principal_id = p.id)`);
  }

  async linkUser(principalId: string, userId: string | null, tx?: DbExecutor): Promise<void> {
    await (tx ?? this.db).update(principals).set({ userId }).where(eq(principals.id, principalId));
  }

  async setMembers(groupId: string, memberIds: readonly string[], tx?: DbExecutor): Promise<void> {
    const members = [...new Set(memberIds)];
    await (tx ?? this.db).transaction(async (t) => {
      await t.delete(principalMembers).where(eq(principalMembers.groupId, groupId));
      for (let from = 0; from < members.length; from += PEOPLE_PER_STATEMENT) {
        const part = members.slice(from, from + PEOPLE_PER_STATEMENT);
        await t.insert(principalMembers).values(part.map((memberId) => ({ groupId, memberId })));
      }
    });
  }

  async membersOf(groupId: string): Promise<PrincipalRecord[]> {
    const rows = await this.db
      .select(COLUMNS)
      .from(principalMembers)
      .innerJoin(principals, eq(principals.id, principalMembers.memberId))
      .where(eq(principalMembers.groupId, groupId))
      .orderBy(asc(principals.kind), asc(principals.name), asc(principals.id));
    return rows.map(toRecord);
  }

  async groupsOf(principalId: string, options: { transitive?: boolean } = {}): Promise<PrincipalRecord[]> {
    // `union`, not `union all`: a group that is, through others, a member of itself ends the walk.
    const found = options.transitive
      ? await this.db.execute(sql`
          with recursive up(id) as (
            select group_id from ${principalMembers} where member_id = ${principalId}
            union
            select m.group_id from ${principalMembers} m join up on m.member_id = up.id
          )
          select id from up`)
      : await this.db.execute(sql`select group_id as id from ${principalMembers} where member_id = ${principalId}`);
    const ids = (found.rows as Array<{ id: string }>).map((row) => row.id);
    if (ids.length === 0) return [];
    const rows = await this.db
      .select(COLUMNS)
      .from(principals)
      .where(inArray(principals.id, ids))
      .orderBy(asc(principals.kind), asc(principals.name), asc(principals.id));
    return rows.map(toRecord);
  }
}

/** The name a principal that is not a person is keyed by: its own, or the word itself. */
function nameOf(key: Exclude<PrincipalKey, { kind: 'person' }>): string {
  return 'name' in key ? key.name : key.kind;
}

function matching(key: PrincipalKey): SQL | undefined {
  // The blind index is compared with the address itself, through drizzle's operator.
  if (key.kind === 'person') return and(eq(principals.kind, 'person'), eq(principals.emailBidx, canonicalEmail(key.email)));
  return and(eq(principals.kind, key.kind), eq(principals.name, nameOf(key)));
}

function toRecord(row: { id: string; kind: string; name: string | null; email: string | null; userId: string | null }): PrincipalRecord {
  // `kind` is `text` with a CHECK, which is what makes this cast honest.
  return { id: row.id, kind: row.kind as PrincipalKind, name: row.name, email: row.email, userId: row.userId };
}
