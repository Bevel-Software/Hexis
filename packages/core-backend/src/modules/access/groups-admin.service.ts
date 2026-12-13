/**
 * Admin Groups service: making and changing the deployment's manual groups,
 * the mode probe, and the switch to directory groups.
 *
 * A group is a node in the database (`modules/roles-groups`). Every edit here
 * is one change of that set, checked whole before it is saved, applied at
 * once on every repository and branch, with a version of each changed group
 * kept. The policy the roles/groups split defines:
 *
 *   - MODE GATE: every mutation refuses in directory mode. Groups are
 *     managed in the identity provider then; a second write surface would
 *     fragment org management, which is the thing the mode exists to prevent.
 *   - COLLISION GATE: create and rename refuse a name whose canonical form is
 *     a role's. A group sharing a role's name is reachable only as
 *     `group/<name>` and is far more likely a mistake than an intent. The
 *     directory can still produce collisions, which precedence then resolves:
 *     the bare name is the ROLE, `group/<name>` the group. The roster names
 *     every rule that spells such a group bare (`bareNameResolvesToRole`) so
 *     an Admin can rewrite it.
 *
 * One operation also changes files: renaming a group rewrites its
 * `group/<name>` tokens in every `access.md` and node frontmatter on the
 * first repository's default branch. That git commit is made first and the
 * group is renamed after it. If the rename then fails, the rules already
 * name the new group, which does not exist yet, so they grant nothing until
 * the rename is run again; running it again finds nothing left to rewrite
 * and renames the group.
 */

import { workspaceIdForBranch } from '../../shared/workspace-id.js';
import type { VersionControlEventBus } from '../version-control/index.js';
import type { AuthUser, IWorkspaceService, IVersionControlService } from '@bevel-software/platform-shared';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import type { ITreeWalker } from '../../shared/fs.contract.js';
import type { IAccessControl } from './access-control.interface.js';
import {
  GROUP_TOKEN_PREFIX,
  canonicalEmail,
  canonicalRoleName,
  groupMemberProblem,
  groupNameProblem,
  hasAccessFrontmatterExtension,
} from '../access-model/index.js';
import {
  activeGroups,
  type DraftGroup,
  type IRolesGroups,
  type RolesGroupsDraft,
  type RolesGroupsSnapshot,
} from '../roles-groups/index.js';
import { AdminLockedCommits, type LockedWrite } from './admin-locked-commit.js';
import { KbReferenceScanner, readableReferences, translateRewriteWriteRefusal } from './reference-scan.js';

/** A group mutation that cannot proceed. `payload.kind` distinguishes the
 *  mode refusal (`'idp-mode'`) for the UI. */
export class GroupsAdminError extends VersionControlDomainError {
  constructor(message: string, status = 422, payload?: Record<string, unknown>) {
    super(message, status, payload);
    this.name = 'GroupsAdminError';
  }
}

/** `manual`: admins manage groups here. `idp`: the directory sync does, and the page is read-only. */
export type GroupsMode = 'manual' | 'idp';

export interface GroupRosterEntry {
  canonical: string;
  displayName: string;
  members: string[];
  /** The members that are bots (`modules/bots`): listed beside the people, and marked "Bot". */
  bots: string[];
  /**
   * Every access rule referencing this group — same scan the rename uses —
   * in a file the roster's viewer can read (see `getRoster`).
   */
  referencedBy: { path: string; verb: string }[];
  /**
   * The access rules that name this group's name BARE while a ROLE of the same
   * name exists. A bare name is the role, so these rules grant the role, not
   * this group — rules written while bare names still meant the group change
   * meaning here. An Admin rewrites each as `group/<Name>` if the group was
   * meant. Empty when no role shares the name. Only files the roster's
   * viewer can read are listed (see `getRoster`).
   */
  bareNameResolvesToRole: { path: string; verb: string }[];
  /**
   * Canonical names of the roles assigned to this group, so the delete
   * confirm can warn that those roles will lose the members they get
   * through it (deleteGroup unassigns them in the same edit).
   */
  assignedToRoles: string[];
}

export interface GroupsRoster {
  mode: GroupsMode;
  groups: GroupRosterEntry[];
}

export class GroupsAdminService {
  /** The commit of a rename's rewritten rule files. */
  private readonly locked: AdminLockedCommits;
  /** Shared cached reference scanner. */
  private readonly references: KbReferenceScanner;

  constructor(
    private readonly rolesGroups: IRolesGroups,
    private readonly workspaceService: IWorkspaceService,
    versionControlService: IVersionControlService,
    private readonly accessControl: IAccessControl,
    /** The composition root's walk — the one the resolver finds access rules with. */
    disk: ITreeWalker,
    private readonly kbDirName: string,
    /** Live-binding thunk: the default branch stays empty until setup. */
    private readonly defaultBranchOf: () => string,
    private readonly eventBus?: VersionControlEventBus,
  ) {
    this.locked = new AdminLockedCommits({
      workspaceService,
      versionControlService,
      accessControl,
      kbDirName,
      defaultBranchOf,
      makeError: (message, status, payload) => new GroupsAdminError(message, status, payload),
      logTag: 'groups-admin',
      contendedSubject: 'Access rules',
    });
    // The event bus keeps the roster's `referencedBy` fresh: a share-dialog
    // grant/revoke on any access.md happens outside this service, and the
    // scanner invalidates its cache on those writes' events (TTL as backstop).
    this.references = new KbReferenceScanner(workspaceService, disk, kbDirName, eventBus);
  }

  /**
   * The workspace of the first repository's default branch, where the rules
   * that name groups are scanned and rewritten. Null before a repository is
   * set up: there is then no rule that could name a group.
   */
  private async rulesWorkspace(): Promise<string | null> {
    const branch = this.defaultBranchOf();
    if (!branch) return null;
    await this.workspaceService.getOrCreateForBranch(branch);
    return workspaceIdForBranch(branch);
  }

  /** Whether groups are managed here or by the directory: the recorded deployment setting. */
  async getMode(): Promise<GroupsMode> {
    return modeOf(await this.rolesGroups.current());
  }

  // ---- Read ---------------------------------------------------------------

  /**
   * Mode + roster, from the same roles and groups the resolver reads, so the
   * page can never disagree with resolution. In directory mode the roster is
   * the directory's groups, read-only in the UI.
   *
   * `viewerEmail` is who the roster is for: `referencedBy` and
   * `bareNameResolvesToRole` name only the files that viewer can read. Being
   * an Admin is not read access to every file, and a path is itself a
   * disclosure.
   */
  async getRoster(viewerEmail: string): Promise<GroupsRoster> {
    const snapshot = await this.rolesGroups.current();
    const workspaceId = await this.rulesWorkspace();
    const referencesByToken =
      workspaceId === null ? new Map<string, { path: string; verb: string }[]>() : await this.references.scan(workspaceId);
    const roles = new Set(snapshot.roles.map((role) => canonicalRoleName(role.name)));
    const mode = modeOf(snapshot);
    const groups: GroupRosterEntry[] = [];
    for (const group of activeGroups(snapshot)) {
      const canonical = canonicalRoleName(group.name);
      groups.push({
        canonical,
        displayName: group.name,
        // Directory members render sorted (no author order to honour);
        // manual members keep the order they were added in.
        members: mode === 'idp' ? [...group.members].sort() : [...group.members],
        bots: group.members.filter((e) => this.accessControl.isBot?.(e) ?? false),
        // A group's references are its `group/<name>` hits, plus its BARE
        // hits while no role shares the name — a bare name is the role when
        // one exists (the roles roster is the mirror image: it counts the
        // bare hits then). Explicit `role/<name>` hits are never a group
        // reference.
        referencedBy: [
          ...(referencesByToken.get(`${GROUP_TOKEN_PREFIX}${canonical}`) ?? []),
          ...(roles.has(canonical) ? [] : referencesByToken.get(canonical) ?? []),
        ],
        bareNameResolvesToRole: roles.has(canonical) ? referencesByToken.get(canonical) ?? [] : [],
        assignedToRoles: snapshot.roles.filter((role) => role.groups.includes(canonical)).map((role) => canonicalRoleName(role.name)),
      });
    }
    if (workspaceId !== null) await this.keepReadableReferences(workspaceId, viewerEmail, groups);
    return { mode, groups };
  }

  /**
   * Drop every `referencedBy` and `bareNameResolvesToRole` row whose file the
   * viewer cannot read. Dropped, not counted: Admin status does not grant
   * read, so a count of rules in unreadable content would be a disclosure.
   */
  private async keepReadableReferences(
    workspaceId: string,
    viewerEmail: string,
    groups: GroupRosterEntry[],
  ): Promise<void> {
    const paths = [
      ...new Set(groups.flatMap((g) => [...g.referencedBy, ...g.bareNameResolvesToRole].map((r) => r.path))),
    ];
    if (paths.length === 0) return;
    const readable = await this.accessControl.canReadBatch(workspaceId, viewerEmail, paths);
    for (const g of groups) {
      g.referencedBy = readableReferences(g.referencedBy, readable);
      g.bareNameResolvesToRole = readableReferences(g.bareNameResolvesToRole, readable);
    }
  }

  /** Display names of the ACTIVE groups (the directory's in directory mode, the manual ones otherwise). */
  async listActiveGroupNames(): Promise<string[]> {
    return activeGroups(await this.rolesGroups.current()).map((g) => g.name);
  }

  /** Manual group display names: what the warning before a switch to directory groups lists. */
  async listManualGroupNames(): Promise<string[]> {
    return (await this.rolesGroups.current()).groups.filter((g) => !g.synced).map((g) => g.name);
  }

  // ---- Mutations ----------------------------------------------------------

  async createGroup(actor: AuthUser, displayName: string): Promise<GroupsRoster> {
    await this.rolesGroups.edit(actor, (draft) => {
      // Mode gate FIRST: in directory mode every mutation must answer the
      // typed 409 (the UI's cue to point at the identity provider). A
      // name-collision 422 for a name like "Admin" would mislead about what
      // is actually refused.
      assertManualMode(draft);
      assertGroupName(displayName);
      assertRoleNameFree(draft, displayName);
      if (manualGroup(draft, canonicalRoleName(displayName))) {
        throw new GroupsAdminError(`a group named '${displayName.trim()}' already exists`);
      }
      draft.groups.push({ name: displayName.trim(), members: [], synced: false });
    });
    return this.getRoster(actor.email);
  }

  /**
   * Delete a group AND unassign it from every role, in one edit: a delete
   * that left the assignments would silently shrink each assigned role's
   * membership behind a mere log warning. Grant references in `access.md`
   * are NOT touched: a grant to a group that is gone resolves to nothing by
   * design (and the roster's `referencedBy` fed the confirm dialog's warning).
   */
  async deleteGroup(actor: AuthUser, canonical: string): Promise<GroupsRoster> {
    await this.rolesGroups.edit(actor, (draft) => {
      assertManualMode(draft);
      const group = requireGroup(draft, canonical);
      draft.groups = draft.groups.filter((g) => g !== group);
      for (const role of draft.roles) role.groups = role.groups.filter((g) => g !== canonical);
    });
    return this.getRoster(actor.email);
  }

  async addMember(actor: AuthUser, canonical: string, email: string): Promise<GroupsRoster> {
    const problem = groupMemberProblem(email);
    if (problem) throw new GroupsAdminError(`${JSON.stringify(email)} ${problem}.`);
    const member = canonicalEmail(email);
    await this.rolesGroups.edit(actor, (draft) => {
      assertManualMode(draft);
      const group = requireGroup(draft, canonical);
      if (!group.members.includes(member)) group.members.push(member);
    });
    return this.getRoster(actor.email);
  }

  async removeMember(actor: AuthUser, canonical: string, email: string): Promise<GroupsRoster> {
    const member = canonicalEmail(email);
    await this.rolesGroups.edit(actor, (draft) => {
      assertManualMode(draft);
      const group = requireGroup(draft, canonical);
      group.members = group.members.filter((m) => m !== member);
    });
    return this.getRoster(actor.email);
  }

  /**
   * Rename a group. When the canonical name changes, every grant reference
   * is rewritten in ONE commit first, and the group is renamed after it (see
   * the module note for what a failure between the two leaves).
   */
  async renameGroup(actor: AuthUser, canonical: string, newDisplayName: string): Promise<GroupsRoster> {
    const newCanonical = canonicalRoleName(newDisplayName);
    // Every refusal the rename can meet is checked before a file is touched.
    const check = (set: RolesGroupsDraft | RolesGroupsSnapshot): void => {
      assertManualMode(set);
      requireGroup(set, canonical);
      assertGroupName(newDisplayName);
      if (newCanonical === canonical) return;
      assertRoleNameFree(set, newDisplayName);
      if (manualGroup(set, newCanonical)) throw new GroupsAdminError(`a group named '${newDisplayName.trim()}' already exists`);
    };
    const snapshot = await this.rolesGroups.current();
    check(snapshot);
    if (newCanonical !== canonical) await this.rewriteReferences(actor, snapshot, canonical, newDisplayName);
    await this.rolesGroups.edit(actor, (draft) => {
      check(draft);
      requireGroup(draft, canonical).name = newDisplayName.trim();
      if (newCanonical === canonical) return;
      // A role names the groups it is assigned to by canonical name.
      for (const role of draft.roles) {
        if (!role.groups.includes(canonical)) continue;
        role.groups = [...new Set(role.groups.map((g) => (g === canonical ? newCanonical : g)))];
      }
    });
    return this.getRoster(actor.email);
  }

  /**
   * Rewrite the grant references to a group that is being renamed
   * (`group/<name>` tokens in `access.md` and node frontmatter, and the bare
   * name while no role owns it) to the explicit `group/<New Name>`, in one
   * commit on the first repository's default branch. Explicit `role/<name>`
   * tokens, and a bare name a role owns, are untouched by design: they name
   * the ROLE, not this group.
   */
  private async rewriteReferences(
    actor: AuthUser,
    snapshot: RolesGroupsSnapshot,
    canonical: string,
    newDisplayName: string,
  ): Promise<void> {
    const workspaceId = await this.rulesWorkspace();
    if (workspaceId === null) return;
    const roleOwnsName = snapshot.roles.some((role) => canonicalRoleName(role.name) === canonical);
    // The rewrite returns each file's ORIGINAL text alongside the new
    // content, so the rollback snapshots reuse the read it already did.
    const refWrites = await this.references.rewriteReferences(
      workspaceId,
      [`${GROUP_TOKEN_PREFIX}${canonical}`, ...(roleOwnsName ? [] : [canonical])],
      `${GROUP_TOKEN_PREFIX}${newDisplayName.trim()}`,
      (message, cause) => new GroupsAdminError(message, 422, { cause }),
      (paths) => this.accessControl.canReadBatch(workspaceId, actor.email, paths),
    );
    const files: LockedWrite[] = refWrites.map((w) => ({ repoRel: w.repoRelativePath, content: w.content, original: w.original }));
    if (files.length === 0) return;
    // The commit gates every file on the actor's write rules and restores all
    // of them on a refusal; a refused file the actor may not read goes unnamed.
    try {
      await this.locked.writeAndCommitLocked(
        workspaceId,
        actor,
        files,
        `Rename group ${canonical} → ${newDisplayName.trim()}`,
      );
    } catch (err) {
      throw await translateRewriteWriteRefusal(
        err,
        (paths) => this.accessControl.canReadBatch(workspaceId, actor.email, paths),
        (message) => new GroupsAdminError(message, 422),
      );
    }
    this.afterRewrite(workspaceId, actor, files.map((f) => f.repoRel));
  }

  /**
   * Switch the deployment to directory groups and remove its manual groups.
   * Called by the directory connect flow AFTER the admin confirmed the
   * warning ("groups you don't recreate in the directory will be lost").
   * One edit. The removed groups keep their versions, so a mistake is undone
   * by restoring them. Answers whether there were manual groups to remove.
   */
  async switchToDirectoryGroups(actor: AuthUser): Promise<boolean> {
    const { value } = await this.rolesGroups.edit(actor, (draft) => {
      const manual = draft.groups.filter((g) => !g.synced);
      draft.groups = draft.groups.filter((g) => g.synced);
      draft.groupsSource = 'directory';
      return manual.length > 0;
    });
    return value;
  }

  // ---- Internals ----------------------------------------------------------

  /** Tell the scanner and open clients that a rename rewrote rule files. */
  private afterRewrite(workspaceId: string, actor: AuthUser, repoRelPaths: string[]): void {
    // The rewrite moved grant references in scanned files (`.md` AND
    // `.tool`); drop the cached scan so the next roster is fresh.
    if (repoRelPaths.some(hasAccessFrontmatterExtension)) this.references.invalidate(workspaceId);
    if (!this.eventBus) return;
    const branch = this.defaultBranchOf();
    for (const repoRel of repoRelPaths) {
      this.eventBus.emit({
        kind: 'file-changed',
        workspaceId,
        branch,
        path: `${this.kbDirName}/${repoRel}`,
        newSha: null,
        byUserId: actor.id,
        byUserName: actor.name,
      });
    }
    this.eventBus.emit({ kind: 'fs-tree-changed', workspaceId, branch });
  }
}

/** The roles and groups a group rule is asked of: a snapshot or a draft. */
export type GroupSet = Pick<RolesGroupsDraft, 'groupsSource'> & {
  readonly roles: readonly { readonly name: string }[];
  readonly groups: readonly { readonly name: string; readonly synced: boolean }[];
};

function modeOf(set: Pick<RolesGroupsSnapshot, 'groupsSource'>): GroupsMode {
  return set.groupsSource === 'directory' ? 'idp' : 'manual';
}

/** Refuse, with the typed 409, a change to groups while the directory owns them. */
export function assertManualMode(set: Pick<RolesGroupsDraft, 'groupsSource'>): void {
  if (set.groupsSource === 'directory') {
    throw new GroupsAdminError('Groups are synced from your identity provider — manage membership there.', 409, {
      kind: 'idp-mode',
    });
  }
}

/** Refuse a name no group may have. */
export function assertGroupName(displayName: string): void {
  const problem = groupNameProblem(displayName);
  if (problem) throw new GroupsAdminError(`group name ${problem}: ${JSON.stringify(displayName)}`);
}

/** The manual group of this canonical name, if there is one. */
export function manualGroup<S extends GroupSet>(set: S, canonical: string): S['groups'][number] | undefined {
  return set.groups.find((g) => !g.synced && canonicalRoleName(g.name) === canonical);
}

function requireGroup(set: RolesGroupsDraft, canonical: string): DraftGroup;
function requireGroup(set: GroupSet, canonical: string): GroupSet['groups'][number];
function requireGroup(set: GroupSet, canonical: string): GroupSet['groups'][number] {
  const group = manualGroup(set, canonical);
  if (!group) throw new GroupsAdminError(`group not found: ${canonical}`, 404);
  return group;
}

/**
 * Refuse a group name that IS a role's. Bare-name precedence (role first)
 * keeps the role safe either way, so this is deliberate FRICTION, not a
 * correctness need: a group named after a role is reachable only as
 * `group/<name>`, which is far more likely a surprise than an intent.
 * Collisions from the directory still happen and precedence resolves them.
 */
export function assertRoleNameFree(set: GroupSet, displayName: string): void {
  const canonical = canonicalRoleName(displayName);
  if (set.roles.some((r) => canonicalRoleName(r.name) === canonical)) {
    throw new GroupsAdminError(
      `'${displayName.trim()}' is a role name — name the group something else (in access rules the bare name '${displayName.trim()}' means the role).`,
      422,
    );
  }
}
