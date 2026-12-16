import { describe, expect, it } from 'vitest';
import { computeSkillUsage, USE_MERGE_GAP_MS, type SkillEventRow } from '../skill-usage.js';

const MIN = 60_000;
const TEN = Date.UTC(2026, 10, 27, 10, 0, 0);

/** One skill load through one agent credential. Exactly one principal column is set, like the table's CHECK asks. */
const row = (over: Partial<SkillEventRow>): SkillEventRow => ({
  manual: 'Plugins/Everyone/rfi',
  userId: 'u-alice',
  keyId: 'k-1',
  connectionId: null,
  pagePath: null,
  at: new Date(TEN),
  ...over,
});
/** A credential is whichever single principal column the event carries. */
const byKey = (keyId: string) => ({ keyId, connectionId: null, pagePath: null });
const byConnection = (connectionId: string) => ({ keyId: null, connectionId, pagePath: null });
const byPage = (pagePath: string) => ({ keyId: null, connectionId: null, pagePath });

describe('computeSkillUsage', () => {
  it('merges loads of one credential that follow the previous one within 30 minutes into one use', () => {
    const stats = computeSkillUsage([
      row({ at: new Date(TEN) }),
      row({ at: new Date(TEN + 1000) }),
      row({ at: new Date(TEN + 20 * MIN) }),
    ]);
    expect(stats.get('Plugins/Everyone/rfi')).toEqual({ people: 1, uses: 1 });
  });

  it('counts two uses when one credential loads with a gap longer than 30 minutes', () => {
    const stats = computeSkillUsage([row({ at: new Date(TEN) }), row({ at: new Date(TEN + 60 * MIN) })]);
    expect(stats.get('Plugins/Everyone/rfi')!.uses).toBe(2);
  });

  it('merges per credential, so two credentials of one person stay two uses', () => {
    const stats = computeSkillUsage([
      row({ ...byKey('k-1'), at: new Date(TEN) }),
      row({ ...byConnection('c-1'), at: new Date(TEN) }),
    ]);
    const skill = stats.get('Plugins/Everyone/rfi')!;
    expect(skill).toMatchObject({ people: 1, uses: 2 });
  });

  it('names a page credential with its person, so two people on one page stay two uses', () => {
    // A page principal is a person and a path (audit.contract.ts): the same
    // path under two viewers is two credentials, however close the loads.
    const stats = computeSkillUsage([
      row({ ...byPage('KB/Home.md'), userId: 'u-alice', at: new Date(TEN) }),
      row({ ...byPage('KB/Home.md'), userId: 'u-bob', at: new Date(TEN + 1000) }),
    ]);
    const skill = stats.get('Plugins/Everyone/rfi')!;
    expect(skill).toMatchObject({ people: 2, uses: 2 });
  });

  it("merges one person's loads of one page like any other credential", () => {
    const stats = computeSkillUsage([
      row({ ...byPage('KB/Home.md'), userId: 'u-alice', at: new Date(TEN) }),
      row({ ...byPage('KB/Home.md'), userId: 'u-alice', at: new Date(TEN + 1000) }),
    ]);
    const skill = stats.get('Plugins/Everyone/rfi')!;
    expect(skill).toMatchObject({ people: 1, uses: 1 });
  });

  it('counts one person once however many credentials and loads they used', () => {
    const stats = computeSkillUsage([
      row({ userId: 'u-alice', ...byKey('k-1'), at: new Date(TEN) }),
      row({ userId: 'u-alice', ...byConnection('c-1'), at: new Date(TEN + MIN) }),
      row({ userId: 'u-bob', ...byKey('k-2'), at: new Date(TEN + 2 * MIN) }),
    ]);
    const skill = stats.get('Plugins/Everyone/rfi')!;
    expect(skill.people).toBe(2);
    expect(skill.uses).toBe(3);
  });

  it('counts skills separately, by their folder', () => {
    const stats = computeSkillUsage([
      row({ manual: 'Plugins/Everyone/rfi', at: new Date(TEN) }),
      row({ manual: 'Plugins/Sales/rfi', at: new Date(TEN + MIN) }),
      row({ manual: 'Plugins/Everyone/rfi', at: new Date(TEN + 2 * MIN) }),
    ]);
    expect(stats.get('Plugins/Everyone/rfi')).toMatchObject({ uses: 1 });
    expect(stats.get('Plugins/Sales/rfi')).toMatchObject({ uses: 1 });
  });

  it('answers an empty map for no events', () => {
    expect(computeSkillUsage([]).size).toBe(0);
  });

  it('merges on a gap of exactly 30 minutes, and not a minute more', () => {
    const exact = computeSkillUsage([row({ at: new Date(TEN) }), row({ at: new Date(TEN + USE_MERGE_GAP_MS) })]);
    expect(exact.get('Plugins/Everyone/rfi')!.uses).toBe(1);
    const over = computeSkillUsage([
      row({ at: new Date(TEN) }),
      row({ at: new Date(TEN + USE_MERGE_GAP_MS + 1) }),
    ]);
    expect(over.get('Plugins/Everyone/rfi')!.uses).toBe(2);
  });
});
