/**
 * Skill usage numbers, counted in TypeScript from one narrow query over the
 * audit log: the query hands over the ok skill events of a time window, this
 * module turns them into `people` and `uses` per skill
 * folder. A pure function, so the counting rules are unit-testable without a
 * database; if the row count ever outgrows it, the same rules can move into
 * SQL without a behavior change.
 */

import { USE_MERGE_GAP_MS } from '@bevel-software/platform-shared';

export { USE_MERGE_GAP_MS };

/** One skill event, exactly the six columns the counting reads. */
export interface SkillEventRow {
  /** The skill folder an event was recorded under; the catalog's `SkillSummary.path` verbatim. */
  manual: string;
  userId: string;
  keyId: string | null;
  connectionId: string | null;
  pagePath: string | null;
  at: Date;
}

export interface SkillUsageStats {
  /** Different persons who loaded the skill. */
  people: number;
  /** Inferred uses: loads of one credential within the merge gap count as one. */
  uses: number;
}

/**
 * The agent credential a load arrived through (the event's principal; the
 * table's CHECK allows exactly one column), named so that a key, an agent
 * connection and a page never merge with each other. A page principal is a
 * person and a path (audit.contract.ts), so the person rides along; a key
 * or a connection has one owner, so for them the person changes nothing.
 */
function credentialOf(row: SkillEventRow): string {
  return `${row.keyId ?? ''}|${row.connectionId ?? ''}|${row.userId}|${row.pagePath ?? ''}`;
}

/**
 * Count skill events per skill folder. The table has no session or request
 * id, so a "use" is inferred: an event merges into the previous event of the
 * SAME skill by the SAME credential when it follows it by 30 minutes or
 * less, never across credentials, which is what keeps two credentials of
 * one person two uses.
 */
export function computeSkillUsage(rows: readonly SkillEventRow[]): Map<string, SkillUsageStats> {
  const bySkill = new Map<string, SkillUsageStats>();
  // Previous event instant per (skill, credential), for the gap rule.
  const lastAt = new Map<string, number>();
  // Distinct persons per skill; a set is only complete after the walk.
  const people = new Map<string, Set<string>>();
  // Rows arrive ordered by `at` (the query orders them); sort defensively
  // anyway, so the counting never depends on the caller.
  const ordered = [...rows].sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const row of ordered) {
    const skill = bySkill.get(row.manual) ?? { people: 0, uses: 0 };
    if (!bySkill.has(row.manual)) bySkill.set(row.manual, skill);
    const at = row.at.getTime();
    const credentialKey = `${row.manual}\u0000${credentialOf(row)}`;
    const prev = lastAt.get(credentialKey);
    if (prev === undefined || at - prev > USE_MERGE_GAP_MS) skill.uses += 1;
    lastAt.set(credentialKey, at);
    let seen = people.get(row.manual);
    if (!seen) people.set(row.manual, (seen = new Set()));
    seen.add(row.userId);
  }
  for (const [manual, seen] of people) bySkill.get(manual)!.people = seen.size;
  return bySkill;
}
