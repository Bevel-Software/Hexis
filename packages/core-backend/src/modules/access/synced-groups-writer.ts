import {
  EMAIL_REGEX,
  GROUP_REF_PREFIX,
  canonicalEmail,
  canonicalRoleName,
  RESERVED_ROLE_NAMES,
} from '../access-model/index.js';
import { unsafeNameReason } from '../access-model/index.js';
import type { IRolesGroups, RolesGroupsActor } from '../roles-groups/index.js';
import { printable } from '../../shared/printable.js';

/**
 * Locale-independent code-unit comparator. `localeCompare` would make the
 * result depend on the process's ambient locale/ICU build: two deployments
 * could then disagree on which of two colliding groups wins.
 */
function codeUnitCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Brings an external directory's groups into the deployment's groups: the
 * synced group nodes the access resolver reads in directory mode.
 *
 * The DIRECTORY ITSELF is not core's business: groups arrive through a
 * {@link SyncedGroupsSource} an overlay provides (e.g. a SCIM mirror fed by
 * Entra/Okta provisioning). Core owns the rules for what becomes a group and
 * the save. Each save replaces the synced groups whole with what the
 * directory holds now, as the directory-sync bot, and keeps a version of
 * every group it changed: those versions are the membership history.
 *
 * {@link syncedGroupsOf} is a PURE function so its determinism is trivially
 * testable; the writer wraps it with debounce (a provisioning cycle is a
 * burst of many directory pushes: one save per burst, not per mutation). A
 * save that changes nothing writes nothing.
 */

/** A member of an externally-synced group, as the writer needs it. */
export interface SyncedGroupMember {
  /** Lowercased primary email — the identity join key; null when the IdP sent none. */
  email: string | null;
  /** Deactivated members stay mirrored upstream but are not made members here. */
  active: boolean;
}

/** A group from the external directory, as the writer needs it. */
export interface SyncedGroupRecord {
  /** The IdP's own identifier, if it sent one — only used to break sort ties. */
  externalId: string | null;
  displayName: string;
  members: SyncedGroupMember[];
}

/**
 * The seam an overlay implements to feed the writer: "the current groups in
 * the external directory." Core never learns HOW they got there (SCIM push,
 * API poll, …).
 */
export interface SyncedGroupsSource {
  listGroups(): Promise<SyncedGroupRecord[]>;
}

export interface SyncedGroups {
  /** The groups to keep, by canonical name order, each with its members sorted. */
  groups: { name: string; members: string[] }[];
  /** Groups/members that could not be taken, human-readable. */
  warnings: string[];
}

/**
 * The groups a directory state becomes. Deterministic: the same directory
 * state gives the same groups whatever order it arrives in. Groups sort by
 * canonical name (ties by externalId), member emails sort by code unit. Left
 * out (each with a warning): groups with unsafe or reserved names,
 * canonical-name duplicates (first wins), and members that are inactive or
 * carry no email (email is the identity join key: a member without one
 * cannot be granted anything).
 */
export function syncedGroupsOf(groups: SyncedGroupRecord[]): SyncedGroups {
  const warnings: string[] = [];
  const byCanonical = new Map<string, SyncedGroupRecord>();

  const sorted = [...groups].sort((a, b) => {
    const byName = codeUnitCompare(canonicalRoleName(a.displayName), canonicalRoleName(b.displayName));
    if (byName !== 0) return byName;
    const byExternalId = codeUnitCompare(a.externalId ?? '', b.externalId ?? '');
    if (byExternalId !== 0) return byExternalId;
    // Full-key duplicates: break the tie on membership, then on the RAW
    // display name (same canonical can differ in case/spacing, and the winner
    // of the first-wins dedup below decides the kept name) — so the result
    // never depends on source array order. The membership key is JSON — a
    // plain delimiter join could collide (an email may legally contain the
    // delimiter characters), and a collision between DIFFERENT member sets
    // would push the tie-break back onto input order.
    const memberKey = (members: SyncedGroupMember[]): string =>
      JSON.stringify(
        members.map((m) => `${JSON.stringify(m.email ?? '')}:${m.active}`).sort(codeUnitCompare),
      );
    const byMembers = codeUnitCompare(memberKey(a.members), memberKey(b.members));
    if (byMembers !== 0) return byMembers;
    return codeUnitCompare(a.displayName, b.displayName);
  });

  // Group names are UNTRUSTED IdP input and flow into warnings that land in
  // logs — rendered `printable`, so a name carrying newlines or ANSI escapes
  // cannot forge a log line. An unsafe name is SKIPPED with a warning instead
  // of refusing the whole sync: a group that cannot be named grants nothing.
  for (const group of sorted) {
    const reason = unsafeNameReason(group.displayName);
    if (reason) {
      warnings.push(`group ${printable(group.displayName)} skipped: ${reason} — rename it in the IdP`);
      continue;
    }
    const canonical = canonicalRoleName(group.displayName);
    if (RESERVED_ROLE_NAMES.has(canonical)) {
      warnings.push(
        `group ${printable(group.displayName)} skipped: '${canonical}' is a reserved name — rename it in the IdP`,
      );
      continue;
    }
    const existing = byCanonical.get(canonical);
    if (existing) {
      warnings.push(
        `group ${printable(group.displayName)} skipped: name collides with ${printable(existing.displayName)} — rename one in the IdP`,
      );
      continue;
    }
    byCanonical.set(canonical, group);
  }

  const out: SyncedGroups['groups'] = [];
  for (const [, group] of byCanonical) {
    const emails = new Set<string>();
    let skippedMembers = 0;
    let malformedMembers = 0;
    for (const member of group.members) {
      if (!member.active || !member.email) {
        skippedMembers++;
        continue;
      }
      // The directory is UNTRUSTED input: an "email" carrying a newline, a
      // leading `#` or the reserved `group:` prefix (which has the shape of
      // an email) is not a member's address. Canonicalize and validate
      // before it may become a member.
      const email = canonicalEmail(member.email);
      if (!EMAIL_REGEX.test(email) || email.startsWith('#') || email.startsWith(GROUP_REF_PREFIX)) {
        malformedMembers++;
        continue;
      }
      emails.add(email);
    }
    if (skippedMembers > 0) {
      warnings.push(
        `group ${printable(group.displayName)}: ${skippedMembers} member${skippedMembers === 1 ? '' : 's'} not taken (inactive or no email)`,
      );
    }
    if (malformedMembers > 0) {
      warnings.push(
        `group ${printable(group.displayName)}: ${malformedMembers} member${malformedMembers === 1 ? '' : 's'} not taken (malformed email)`,
      );
    }
    out.push({ name: group.displayName.trim(), members: [...emails].sort(codeUnitCompare) });
  }

  return { groups: out, warnings };
}

export interface SyncedGroupsWriteResult {
  /** False when the directory's groups matched what is already saved. */
  changed: boolean;
  groupCount: number;
  warnings: string[];
}

export interface SyncedGroupsWriterDeps {
  source: SyncedGroupsSource;
  rolesGroups: Pick<IRolesGroups, 'edit'>;
  /** Who the saves are made as: the directory-sync bot. */
  bot: RolesGroupsActor;
  /** Trailing-edge debounce for provisioning bursts. */
  debounceMs?: number;
  log?: (message: string) => void;
}

const DEFAULT_DEBOUNCE_MS = 10_000;

export class SyncedGroupsWriter {
  private timer: NodeJS.Timeout | null = null;
  /** Serializes writes: a mutation landing mid-write queues one follow-up. */
  private inflight: Promise<SyncedGroupsWriteResult> | null = null;
  private rerunWanted = false;

  constructor(private readonly deps: SyncedGroupsWriterDeps) {}

  /**
   * Note a directory mutation; (re)arm the debounce timer. Called on every
   * successful ingress/degress, so a provisioning burst keeps pushing the
   * timer and the write lands once, after the burst goes quiet.
   */
  notifyMutation(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.writeNow().catch((err) => {
        this.deps.log?.(
          `[directory-sync] deferred synced-groups write failed: ${err instanceof Error ? err.message : err}`,
        );
      });
    }, this.deps.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    // Never hold the process open for a pending write.
    this.timer.unref?.();
  }

  /** Save the directory's groups now, skipping the debounce. */
  async writeNow(): Promise<SyncedGroupsWriteResult> {
    if (this.inflight) {
      // A write is running against a snapshot that may predate this call —
      // ask for one follow-up run and share ITS eventual result semantics by
      // awaiting the current one first (callers only need "a write covering
      // my mutation happened"; the follow-up covers it).
      this.rerunWanted = true;
      await this.inflight.catch(() => undefined);
      if (this.inflight) return this.inflight;
    }
    this.inflight = this.runOnce();
    try {
      let result = await this.inflight;
      while (this.rerunWanted) {
        this.rerunWanted = false;
        this.inflight = this.runOnce();
        result = await this.inflight;
      }
      return result;
    } finally {
      this.inflight = null;
    }
  }

  /**
   * One save: the synced groups become exactly what the directory holds, and
   * the deployment is recorded as using directory groups. A group that keeps
   * its name keeps its node (and so its address and history); one the
   * directory no longer sends is removed. The edit writes only what differs,
   * so a directory that did not change saves nothing.
   */
  private async runOnce(): Promise<SyncedGroupsWriteResult> {
    const synced = syncedGroupsOf(await this.deps.source.listGroups());
    for (const w of synced.warnings) this.deps.log?.(`[directory-sync] ${w}`);
    const { changed } = await this.deps.rolesGroups.edit(this.deps.bot, (draft) => {
      const held = new Map(draft.groups.filter((g) => g.synced).map((g) => [canonicalRoleName(g.name), g]));
      draft.groups = [
        ...draft.groups.filter((g) => !g.synced),
        ...synced.groups.map((group) => ({ ...held.get(canonicalRoleName(group.name)), name: group.name, members: group.members, synced: true })),
      ];
      draft.groupsSource = 'directory';
    });
    return { changed, groupCount: synced.groups.length, warnings: synced.warnings };
  }

  /** Cancel any pending debounce (shutdown/tests). */
  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
