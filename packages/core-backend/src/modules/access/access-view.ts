import type {
  AccessDecisionSource,
  AccessTargetKind,
  DenialSources,
  GrantSource,
  GrantSources,
  HolderList,
  IAccessControl,
  ResolvedPrincipal,
} from './access-control.interface.js';
import {
  canonicalRoleName,
  isBuiltInPrincipal,
  KNOWN_VERBS,
  ROLE_TOKEN_PREFIX,
  GROUP_TOKEN_PREFIX,
  type Verb,
} from '../access-model/index.js';

/**
 * The resolved access view of one target, as the Manage access dialog reads it
 * (`GET /api/workspace/:id/access`): the caller's four verdicts, the eligible
 * principals per verb, and per-principal, per-verb grant sources. Shared by
 * that route and by `file_stat`'s access roster, so both list the same people.
 */
export async function resolveAccessView(
  accessControl: IAccessControl,
  workspaceId: string,
  repoRelTarget: string,
  userEmail: string,
  kind: AccessTargetKind,
) {
  const [canRead, canWrite, canDownload, canOwner, eligible, readers, owners, downloaders, deniedHere, deniedAboveCandidates] =
    await Promise.all([
      accessControl.canRead(workspaceId, userEmail, repoRelTarget),
      accessControl.canWrite(workspaceId, userEmail, repoRelTarget),
      accessControl.canDownload(workspaceId, userEmail, repoRelTarget),
      accessControl.canOwner(workspaceId, userEmail, repoRelTarget),
      accessControl.eligibleWriters(workspaceId, repoRelTarget),
      accessControl.eligibleReaders(workspaceId, repoRelTarget),
      accessControl.eligibleOwners(workspaceId, repoRelTarget),
      accessControl.eligibleDownloaders(workspaceId, repoRelTarget),
      // The principals this target RESTRICTS. They hold nothing through it, so
      // no eligible list can carry them — yet the `deny` naming them is an entry
      // ON this target, and the dialog's row for it is where the restriction is
      // lifted. Unioned into the row set below alongside the holders.
      accessControl.locallyDeniedPrincipals?.(workspaceId, kind, repoRelTarget) ??
        Promise.resolve({ principals: [], users: [] }),
      // The principals a folder ABOVE names in a `deny`. One the eligible lists
      // already carry has its row; one they do not (a member of a role that
      // can edit, denied by name) would have none, and the role's row would
      // overstate who can edit. Candidates only: kept below where
      // `denialSources` confirms the deny still applies here.
      accessControl.locallyDeniedPrincipals?.(workspaceId, kind, repoRelTarget, { scope: 'inherited' }) ??
        Promise.resolve({ principals: [], users: [] }),
    ]);

  // Per-principal, per-verb origin (direct / ancestor — MECE over editable
  // files). Keyed `u:<email>` / `r:<role>` / `g:<group>` to match the
  // dialog's row keys, so each row can show where its access comes from and
  // which verbs are removable here. Groups get their OWN `g:` namespace: a
  // group and a role sharing a name are DIFFERENT principals (`group/<name>`
  // vs the bare name and `role/<name>`), and one shared `r:` entry could only
  // describe one of them. Each kind resolves through the explicit token that
  // IS that principal — a group through `group/<name>`, a role through
  // `role/<name>` (the built-ins `everyone` and `Agents` keep their bare spelling, they have no
  // alias); the bare spelling counts toward whichever kind owns it. A row whose verbs resolve only via a
  // group/everyone/rescue has no source (the verb is absent) and renders
  // non-actionable. Built over the union of every principal in the four
  // eligible lists (kinded `principals`, with the name-only `roles` list as
  // the all-roles fallback) PLUS every principal this target DENIES — a
  // restriction is an entry here too, and a principal denied every verb
  // appears in no eligible list at all.
  const collectives = new Map<string, ResolvedPrincipal>();
  const addCollective = (p: ResolvedPrincipal) => {
    const key = rowKey(p);
    if (!collectives.has(key)) collectives.set(key, p);
  };
  for (const list of [eligible, readers, owners, downloaders]) {
    const kinded =
      list.principals ?? list.roles.map((name) => ({ name, kind: 'role' as const }));
    for (const p of kinded) addCollective(p);
  }
  for (const p of deniedHere.principals) addCollective(p);
  // The keys only an inherited deny brings in — each dropped again below unless
  // a denial source confirms it.
  const aboveOnly = new Set<string>();
  for (const p of deniedAboveCandidates.principals) {
    if (!collectives.has(rowKey(p))) aboveOnly.add(rowKey(p));
    addCollective(p);
  }
  const userSet = new Map<string, { name: string; email: string }>();
  for (const u of [
    ...eligible.users,
    ...readers.users,
    ...owners.users,
    ...downloaders.users,
    ...deniedHere.users,
  ]) {
    // First writer wins, and the eligible lists come first deliberately: they
    // carry the roster's display name, while a deny line carries only whatever
    // the file spelled.
    if (!userSet.has(u.email.toLowerCase())) userSet.set(u.email.toLowerCase(), u);
  }
  for (const u of deniedAboveCandidates.users) {
    const key = u.email.toLowerCase();
    if (userSet.has(key)) continue;
    userSet.set(key, u);
    aboveOnly.add(`u:${key}`);
  }
  const deniedAboveKeys = new Set(deniedAboveCandidates.users.map((u) => `u:${u.email.toLowerCase()}`));
  const sources: Record<string, GrantSources> = {};
  // Denials ride in their OWN map, keyed the same way. A row reads both: the
  // grants say where each held verb comes from, the denials say why each missing
  // one is missing — "restricted here" as against never granted.
  const denials: Record<string, DenialSources> = {};
  await Promise.all([
    ...[...collectives.entries()].map(async ([key, p]) => {
      const token =
        p.kind === 'group'
          ? `${GROUP_TOKEN_PREFIX}${p.name}`
          : p.kind === 'role' && !isBuiltInPrincipal(canonicalRoleName(p.name))
            ? `${ROLE_TOKEN_PREFIX}${p.name}`
            : p.name;
      const principal = { kind: 'role' as const, role: token };
      const [grants, denied] = await Promise.all([
        accessControl.grantSources(workspaceId, kind, repoRelTarget, principal),
        accessControl.denialSources?.(workspaceId, kind, repoRelTarget, principal) ??
          Promise.resolve({} as DenialSources),
      ]);
      sources[key] = grants;
      if (Object.keys(denied).length > 0) denials[key] = denied;
    }),
    ...[...userSet.values()].map(async (u) => {
      const principal = { kind: 'user' as const, email: u.email };
      const [grants, reported] = await Promise.all([
        accessControl.grantSources(workspaceId, kind, repoRelTarget, principal),
        accessControl.denialSources?.(workspaceId, kind, repoRelTarget, principal) ??
          Promise.resolve({} as DenialSources),
      ]);
      const key = `u:${u.email.toLowerCase()}`;
      const denied: DenialSources = { ...reported };
      // Every person a parent's deny names is put to the gate, verb by verb,
      // whether or not another list already carries them: `denialSources`
      // stops at a closer grant naming the PERSON, not at one naming a role
      // they belong to, and a row saying "restricted" about a verb the gate
      // allows would be the overstatement this row exists to correct, the
      // other way round.
      if (deniedAboveKeys.has(key)) {
        const gates: Record<Verb, () => Promise<boolean>> = {
          read: () => accessControl.canRead(workspaceId, u.email, repoRelTarget),
          write: () => accessControl.canWrite(workspaceId, u.email, repoRelTarget),
          download: () => accessControl.canDownload(workspaceId, u.email, repoRelTarget),
          owner: () => accessControl.canOwner(workspaceId, u.email, repoRelTarget),
        };
        await Promise.all(
          KNOWN_VERBS.filter((verb) => denied[verb]).map(async (verb) => {
            if (await gates[verb]()) delete denied[verb];
          }),
        );
      }
      sources[key] = grants;
      if (Object.keys(denied).length > 0) denials[key] = denied;
    }),
  ]);

  // Kept: a candidate an ancestor's deny still restricts here. One a closer
  // grant beat holds nothing the view can explain; if it was in no other list,
  // it gets no row, and no sources either.
  const kept = (key: string) =>
    Object.values(denials[key] ?? {}).some((list) => (list ?? []).some((s) => s.kind === 'ancestor'));
  for (const key of aboveOnly) {
    if (!kept(key)) {
      delete sources[key];
      delete denials[key];
    }
  }
  const deniedAbove = {
    principals: deniedAboveCandidates.principals.filter((p) => kept(rowKey(p))),
    users: deniedAboveCandidates.users.filter((u) => kept(`u:${u.email.toLowerCase()}`)),
  };

  return {
    canRead,
    canWrite,
    canDownload,
    canOwner,
    eligible,
    readers,
    owners,
    downloaders,
    sources,
    denials,
    deniedHere,
    deniedAbove,
  };
}

export type AccessView = Awaited<ReturnType<typeof resolveAccessView>>;

/** The dialog's row key for a collective principal. */
function rowKey(p: ResolvedPrincipal): string {
  return `${p.kind === 'group' ? 'g' : p.kind === 'plugin' ? 'p' : 'r'}:${p.name.toLowerCase()}`;
}

/**
 * A principal as its grant names it — a group, a role, a plugin principal
 * (`plugin/<Name>/<verb>`), or a person granted directly. The reduced
 * {@link RosterEntry} without the sources, for consumers that only need to
 * know WHO holds a verb: the move confirmation's before/after lists.
 */
export interface AccessPrincipalRef {
  kind: 'group' | 'role' | 'plugin' | 'person';
  name: string;
  email?: string;
}

/**
 * The principals holding one verb, in the roster's order — collectives as the
 * resolver kinded them, then the directly granted people. An older resolver
 * double omitting `principals` degrades to the name-only `roles` (all roles),
 * exactly as `accessRoster` does, so the two never disagree about a name.
 */
export function holderPrincipals(list: HolderList): AccessPrincipalRef[] {
  const kinded = list.principals ?? list.roles.map((name) => ({ name, kind: 'role' as const }));
  return [
    ...kinded.map((p): AccessPrincipalRef => ({ kind: p.kind, name: p.name })),
    ...list.users.map((u): AccessPrincipalRef => ({ kind: 'person', name: u.name, email: u.email })),
  ];
}

/** One principal holding one verb, with every scope that names it for that verb, closest first. */
export interface RosterEntry {
  kind: 'group' | 'role' | 'plugin' | 'person';
  name: string;
  email?: string;
  /**
   * Where the grant is written, closest (effective) first. Empty when the
   * principal holds the verb without a line naming it here — the built-in
   * `everyone` made public by a plugin, for instance.
   */
  sources: AccessDecisionSource[];
}

export type AccessRoster = Record<Verb, RosterEntry[]>;

/** A grant source in the folder / frontmatter terms `file_stat` reports. */
function toDecisionSource(
  source: GrantSource,
  kind: AccessTargetKind,
  repoRelTarget: string,
): AccessDecisionSource {
  if (source.kind === 'ancestor') {
    const slash = source.path.lastIndexOf('/');
    return { kind: 'folder', path: slash === -1 ? '' : source.path.slice(0, slash), inherited: true };
  }
  return kind === 'folder'
    ? { kind: 'folder', path: repoRelTarget, inherited: false }
    : { kind: 'frontmatter', path: repoRelTarget, inherited: false };
}

/**
 * The principals per verb, as the Manage access dialog lists them — groups,
 * roles, plugin principals, then directly granted people — each with where its
 * grant comes from.
 */
export function accessRoster(view: AccessView, kind: AccessTargetKind, repoRelTarget: string): AccessRoster {
  const lists: Record<Verb, AccessView['eligible']> = {
    read: view.readers,
    write: view.eligible,
    download: view.downloaders,
    owner: view.owners,
  };
  const sourcesFor = (key: string, verb: Verb) =>
    (view.sources[key]?.[verb] ?? []).map((s) => toDecisionSource(s, kind, repoRelTarget));
  const roster = {} as AccessRoster;
  for (const verb of KNOWN_VERBS) {
    const list = lists[verb];
    const kinded = list.principals ?? list.roles.map((name) => ({ name, kind: 'role' as const }));
    roster[verb] = [
      ...kinded.map((p): RosterEntry => ({ kind: p.kind, name: p.name, sources: sourcesFor(rowKey(p), verb) })),
      ...list.users.map((u): RosterEntry => ({
        kind: 'person',
        name: u.name,
        email: u.email,
        sources: sourcesFor(`u:${u.email.toLowerCase()}`, verb),
      })),
    ];
  }
  return roster;
}

/**
 * A person named in an access list, plus whether an ACCOUNT exists for that
 * email yet — `false` until they sign in for the first time.
 *
 * Under single sign-on the account is created BY that first sign-in, so a
 * grant written ahead of time necessarily names an email with no account.
 * That is a real use case and stays allowed: nothing anywhere gates on this
 * flag. It exists so the share dialog can put a quiet "hasn't signed in yet"
 * beside the chip and the row, which is what makes a mistyped address
 * visible — and it turns true by itself the first time the person signs in,
 * so the note goes away without anyone editing the grant.
 */
export interface AccessViewUser {
  name: string;
  email: string;
  hasAccount: boolean;
}

type Labelled<L extends { users: { name: string; email: string }[] }> = Omit<L, 'users'> & {
  users: AccessViewUser[];
};

/** {@link AccessView} with every person carrying {@link AccessViewUser.hasAccount}. */
export type LabelledAccessView = Omit<
  AccessView,
  'eligible' | 'readers' | 'owners' | 'downloaders' | 'deniedHere' | 'deniedAbove'
> & {
  eligible: Labelled<AccessView['eligible']>;
  readers: Labelled<AccessView['readers']>;
  owners: Labelled<AccessView['owners']>;
  downloaders: Labelled<AccessView['downloaders']>;
  /**
   * Restricted here, labelled the same way. A `deny` on a mistyped address
   * restricts nobody and looks fine — this row is where such a typo would
   * otherwise stay invisible.
   */
  deniedHere: Labelled<AccessView['deniedHere']>;
  /** Restricted by a folder above, labelled the same way. */
  deniedAbove: Labelled<AccessView['deniedAbove']>;
};

/**
 * Every distinct email the view names, canonical (trimmed + lowercased) — the
 * exact set to look accounts up by, and no more: the lookup is scoped to the
 * people this one view mentions rather than reading the whole users table.
 */
export function emailsInView(view: AccessView): string[] {
  return [
    ...new Set(
      [
        ...view.eligible.users,
        ...view.readers.users,
        ...view.owners.users,
        ...view.downloaders.users,
        ...view.deniedHere.users,
        ...view.deniedAbove.users,
      ]
        .map((u) => u.email.trim().toLowerCase())
        .filter((e) => e.length > 0),
    ),
  ];
}

/**
 * Mark each person in the view against `accountEmails` (canonical forms, as
 * {@link emailsInView} produces). Pure: the caller does the one database
 * lookup, this decides nothing but the label.
 */
export function labelAccountHolders(
  view: AccessView,
  accountEmails: ReadonlySet<string>,
): LabelledAccessView {
  const mark = <L extends { users: { name: string; email: string }[] }>(list: L): Labelled<L> => ({
    ...list,
    users: list.users.map((u) => ({
      ...u,
      hasAccount: accountEmails.has(u.email.trim().toLowerCase()),
    })),
  });
  return {
    ...view,
    eligible: mark(view.eligible),
    readers: mark(view.readers),
    owners: mark(view.owners),
    downloaders: mark(view.downloaders),
    deniedHere: mark(view.deniedHere),
    deniedAbove: mark(view.deniedAbove),
  };
}
