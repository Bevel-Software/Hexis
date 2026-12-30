/**
 * The write side of access control: grant, revoke and restrict a principal
 * on a file or folder, as rows. `AccessControlService` answers; this changes
 * what it answers from.
 *
 * What this service owns:
 *   - Verbs are independent. A grant adds exactly the verb asked for.
 *   - A rule stands on a node of the main branch. A path with no node there
 *     (a file only a draft has) is refused: publish it first.
 *   - A revoke removes what it is asked to. There is no last-owner guard and
 *     no self-lockout guard. The one refusal is Admin's write at the top of
 *     a space (see `removesAdminRootWrite`).
 *   - Every change is recorded (`access_changes`) and reported
 *     (`IAccessControl.rulesChanged`).
 *
 * Paths are from the repository's root, as `IAccessControl` takes them. The
 * caller has already decided that the acting person may change the rules.
 */

import { repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import {
  sameWord,
  type IAccessRules,
  type RuleChangeBy,
  type RuleEditOutcome,
  type RuleNode,
  type RulePrincipal,
  type RuleTarget,
  type RuleWord,
} from '../access-index/index.js';
import type { NodeChain } from '../nodes/index.js';
import {
  ADMIN_CANONICAL,
  KNOWN_VERBS,
  canonicalRoleName,
  splitPrincipalToken,
  validatePrincipal,
  type Principal,
  type Verb,
} from '../access-model/index.js';
import type { IRolesGroupsSource } from '../roles-groups/index.js';
import { spaceHolding, type SpaceView } from '../spaces/index.js';
import type { IAccessControl } from './access-control.interface.js';
import { rulePrincipalOf } from './access-import.js';

/** Whether the target is a folder or a file. */
export type TargetKind = 'folder' | 'file';

/** A change to the rules that is refused: a bad principal, an unknown role or group, a lockout. */
export class AccessMutationError extends VersionControlDomainError {
  constructor(message: string, status = 400, payload?: Record<string, unknown>) {
    super(message, status, payload);
    this.name = 'AccessMutationError';
  }
}

/** The refusal for a change that would take Admin's write away at the top of a space. */
export const ADMIN_ROOT_WRITE_MESSAGE =
  'Admins always keep write access at the root so the deployment cannot lock itself out.';

/** The refusal for a rule on something the main branch does not hold yet. */
export const PUBLISH_FIRST_MESSAGE = 'Access is set on published content. Publish this first, then change its access.';

/**
 * Whether revoking or denying `principal` on `verb` (absent: every verb) at
 * this target touches the Admin role's write at the top of a space: the
 * space's own rules, or a file directly in it. The resolver ignores such a
 * rule (the Admin write floor), so writing it would only leave a rule that
 * says something the app does not do. A bare `Admin` is the role;
 * `group/Admin` is a group and never the role. `pathInSpace` is the path
 * from the top of the space.
 */
export function removesAdminRootWrite(kind: TargetKind, pathInSpace: string, principal: Principal, verb: Verb | undefined): boolean {
  if (principal.kind !== 'role') return false;
  if (!touchesRootWrite(kind, pathInSpace, verb)) return false;
  const { prefix, name } = splitPrincipalToken(canonicalRoleName(principal.role));
  return prefix !== 'group' && name === ADMIN_CANONICAL;
}

function touchesRootWrite(kind: TargetKind, pathInSpace: string, verb: Verb | undefined): boolean {
  if (verb !== undefined && verb !== 'write') return false;
  return kind === 'folder' ? pathInSpace === '' : !pathInSpace.includes('/');
}

function adminRootWriteRefusal(): AccessMutationError {
  return new AccessMutationError(ADMIN_ROOT_WRITE_MESSAGE, 403, { kind: 'admin-root-write' });
}

function ownAccessRefusal(): AccessMutationError {
  return new AccessMutationError(
    'Nothing was changed: this would take away your own right to change this access, so you could not undo it. Ask the person, and pass `confirm: true` if they want it.',
    409,
    { kind: 'own-access' },
  );
}

/**
 * Who may change the rules of a path, answer a request for access to it, or
 * be told who holds what on it: whoever may write it, and an Admin who may
 * read it. An Admin shut out of a folder (a personal one) cannot let
 * themself in. One rule for the Share dialog's routes and for requests.
 */
export async function mayChangeRules(
  accessControl: Pick<IAccessControl, 'canWrite' | 'canRead' | 'isAdmin'>,
  workspaceId: string,
  userEmail: string,
  repoRelPath: string,
): Promise<boolean> {
  if (await accessControl.canWrite(workspaceId, userEmail, repoRelPath)) return true;
  return (await accessControl.isAdmin(userEmail)) && (await accessControl.canRead(workspaceId, userEmail, repoRelPath));
}

export interface AccessMutationDeps {
  readonly rules: IAccessRules;
  readonly accessControl: IAccessControl;
  /** Every live space, as this worker knows them. */
  readonly spaces: () => readonly SpaceView[];
  readonly principals: IRolesGroupsSource;
}

/** What a change did: whether anything changed, and on which node. */
export interface AccessMutationResult {
  changed: boolean;
  nodeId: string;
  /** A grant asked to keep a denial found one of its verb there, and wrote nothing beside it. */
  denied?: true;
}

/** One change of a principal's rules on a target, made. */
type RuleEdit = Extract<RuleEditOutcome, { ok: true }> & { changed: boolean; takeBack(): Promise<void> };

export class AccessMutationService {
  constructor(private readonly deps: AccessMutationDeps) {}

  /** Where the rules of a path of a repository stand. */
  private targetOf(workspaceId: string, repoRelTarget: string): { target: RuleTarget & { path: string }; pathInSpace: string } {
    const space = spaceHolding(this.deps.spaces(), repositoryKeyOfWorkspaceId(workspaceId), repoRelTarget);
    if (!space) throw new AccessMutationError('This path is in no space, so it has no access of its own.', 404, { kind: 'no-space' });
    const pathInSpace =
      space.folder === '' ? repoRelTarget : repoRelTarget === space.folder ? '' : repoRelTarget.slice(space.folder.length + 1);
    return { target: { spaceId: space.id, path: pathInSpace }, pathInSpace };
  }

  /** The node of the main branch at a path of a repository; null when only a draft has the path. Throws when no space holds it. */
  async nodeAt(workspaceId: string, repoRelTarget: string): Promise<RuleNode | null> {
    return this.deps.rules.nodeAt(this.targetOf(workspaceId, repoRelTarget).target);
  }

  /**
   * Grant, revoke or deny one verb for one principal on the node of a kind
   * (`Nodes/<Kind>`). Its rules apply to every node of the kind, and nothing
   * is inherited into it, so a denial takes effect unless the principal is
   * an Admin, who keeps it through the floor. `keeps` as for {@link revoke}.
   */
  async changeOnKind(kind: string, action: 'grant' | 'revoke' | 'deny', verb: Verb, principal: Principal, by: RuleChangeBy, keeps?: () => Promise<boolean>): Promise<AccessMutationResult> {
    return this.changeOutside({ kind }, (email) => this.deps.accessControl.canOnKind(email, kind, verb), action, verb, principal, by, keeps);
  }

  /** The same on one node outside any space (`Nodes/<Kind>/<id>`): the last of `chain`, whose rules come before those of what it follows. */
  async changeOnNode(chain: NodeChain, action: 'grant' | 'revoke' | 'deny', verb: Verb, principal: Principal, by: RuleChangeBy, keeps?: () => Promise<boolean>): Promise<AccessMutationResult> {
    const nodeId = chain.nodeIds[chain.nodeIds.length - 1]!;
    const holds = async (email: string): Promise<boolean> => (await this.deps.accessControl.canOnNodes(email, verb, [chain]))[0] === true;
    return this.changeOutside({ nodeId }, holds, action, verb, principal, by, keeps);
  }

  private async changeOutside(
    target: RuleTarget,
    holds: (email: string) => Promise<boolean>,
    action: 'grant' | 'revoke' | 'deny',
    verb: Verb,
    principal: Principal,
    by: RuleChangeBy,
    keeps?: () => Promise<boolean>,
  ): Promise<AccessMutationResult> {
    const who = await this.principalOf(principal);
    const done = await this.edit(by, target, who, action, verb, (now) => {
      const others = now.filter((word) => word.verb !== verb);
      return action === 'revoke' ? others : [...others, { verb, deny: action === 'deny' }];
    });
    if (action === 'deny' && done.changed && principal.kind === 'user' && (await holds(principal.email))) {
      await done.takeBack();
      throw new AccessMutationError('The restriction had no effect: this person still has access here.', 409, { kind: 'deny-ineffective' });
    }
    await this.refuseUnlessKept(done, keeps);
    return { changed: done.changed, nodeId: done.nodeId };
  }

  /** Who a principal of the Share dialog is, among the principals that exist. */
  private async principalOf(principal: Principal): Promise<RulePrincipal> {
    let safe: Principal;
    try {
      safe = validatePrincipal(principal);
    } catch (err) {
      throw new AccessMutationError(err instanceof Error ? err.message : 'invalid principal', 400);
    }
    if (safe.kind === 'user') return { kind: 'person', email: safe.email, displayName: safe.displayName };
    const plugins = new Set((await this.deps.rules.snapshot()).plugins.map((plugin) => plugin.plugin));
    const found = rulePrincipalOf(
      { kind: 'role', role: canonicalRoleName(safe.role), displayRole: safe.role, deny: false },
      await this.deps.principals.current(),
      plugins,
    );
    if (!found) throw new AccessMutationError(`No role, group or plugin is named "${safe.role}".`, 404, { kind: 'unknown-principal' });
    return found;
  }

  private settled(outcome: RuleEditOutcome): Extract<RuleEditOutcome, { ok: true }> {
    if (outcome.ok) return outcome;
    if (outcome.reason === 'no-node') throw new AccessMutationError(PUBLISH_FIRST_MESSAGE, 409, { kind: 'publish-first' });
    throw new AccessMutationError('That role, group or plugin no longer exists.', 404, { kind: 'unknown-principal' });
  }

  private async edit(
    by: RuleChangeBy,
    target: RuleTarget,
    principal: RulePrincipal,
    action: string,
    verb: Verb | undefined,
    next: (now: readonly RuleWord[]) => readonly RuleWord[],
  ): Promise<RuleEdit> {
    let after: readonly RuleWord[] = [];
    const { value, nodeIds } = await this.deps.rules.write(by, (writer) =>
      writer.edit({ target, principal, next: (now) => (after = next(now)), action, verb }),
    );
    const done = this.settled(value);
    if (nodeIds.length > 0) this.deps.accessControl.rulesChanged(nodeIds);
    return { ...done, changed: nodeIds.length > 0, takeBack: () => this.takeBack(by, target, principal, verb, { before: done.before, after }) };
  }

  /**
   * Put the principal's rules on the target back as they were before a
   * change, unless somebody changed them again since: theirs stays.
   */
  private async takeBack(
    by: RuleChangeBy,
    target: RuleTarget,
    principal: RulePrincipal,
    verb: Verb | undefined,
    { before, after }: { before: readonly RuleWord[]; after: readonly RuleWord[] },
  ): Promise<void> {
    await this.edit(by, target, principal, 'revoke', verb, (now) =>
      now.length === after.length && now.every((word) => after.some((held) => sameWord(held, word))) ? before : now,
    );
  }

  /** Take `done` back and refuse it when `keeps` answers false after it; also when that cannot be told. */
  private async refuseUnlessKept(done: RuleEdit, keeps: (() => Promise<boolean>) | undefined): Promise<void> {
    if (!done.changed || !keeps) return;
    let kept: boolean;
    try {
      kept = await keeps();
    } catch (err) {
      await done.takeBack();
      throw err;
    }
    if (kept) return;
    await done.takeBack();
    throw ownAccessRefusal();
  }

  /**
   * Grant `principal` `verb` on the target. Adds exactly this verb, and takes
   * away a denial of it here: left beside the grant, a `deny read` would still
   * stop the download that a folder above grants. `keepDenial` leaves it,
   * and then writes no grant beside it (`denied`): for a grant the platform
   * writes by itself, where a denial is a person's decision it must not undo,
   * and a grant beside a denial of the same principal wins (`access-resolver.ts`).
   * A no-op when nothing here changes.
   */
  async grant(
    workspaceId: string,
    _kind: TargetKind,
    repoRelTarget: string,
    verb: Verb,
    principal: Principal,
    by: RuleChangeBy,
    { keepDenial = false }: { keepDenial?: boolean } = {},
  ): Promise<AccessMutationResult> {
    const { target } = this.targetOf(workspaceId, repoRelTarget);
    const word: RuleWord = { verb, deny: false };
    let denied = false;
    const done = await this.edit(by, target, await this.principalOf(principal), 'grant', verb, (now) => {
      denied = keepDenial && now.some((held) => held.verb === verb && held.deny);
      if (denied) return now;
      const kept = now.filter((held) => held.verb !== verb || !held.deny);
      return kept.some((held) => sameWord(held, word)) ? kept : [...kept, word];
    });
    return { changed: done.changed, nodeId: done.nodeId, ...(denied ? { denied: true as const } : {}) };
  }

  /**
   * Revoke `principal` from the target: every rule that names them there, or
   * only those of `verb` when given. Grants and restrictions both go. With
   * `keeps`, a change after which it answers false is put back and refused.
   */
  async revoke(
    workspaceId: string,
    kind: TargetKind,
    repoRelTarget: string,
    principal: Principal,
    by: RuleChangeBy,
    verb?: Verb,
    keeps?: () => Promise<boolean>,
  ): Promise<AccessMutationResult> {
    const { target, pathInSpace } = this.targetOf(workspaceId, repoRelTarget);
    const who = await this.principalOf(principal);
    const goes = (word: RuleWord): boolean => verb === undefined || word.verb === verb;
    const done = await this.edit(by, target, who, 'revoke', verb, (now) => {
      // Refused only when a write grant of Admin would really go.
      const writeGoes = now.some((word) => goes(word) && word.verb === 'write' && !word.deny);
      if (writeGoes && removesAdminRootWrite(kind, pathInSpace, principal, verb)) throw adminRootWriteRefusal();
      return now.filter((word) => !goes(word));
    });
    await this.refuseUnlessKept(done, keeps);
    return { changed: done.changed, nodeId: done.nodeId };
  }

  /**
   * Restrict access to just this target: deny `principal` here, so a grant
   * that comes from a folder above stops at it. With `verb`, only that verb
   * is denied; without, every verb.
   *
   * A grant and a denial of one verb to one principal on one node would let
   * the grant win, so the grant is taken away first. After the change the
   * verdict is asked again: when the principal still holds the access (an
   * `owner` grant beats a `deny write`), the rules are put back and the
   * change is refused, so a restriction never reports a success it did not
   * have. `keeps` as for {@link revoke}.
   */
  async denyHere(
    workspaceId: string,
    kind: TargetKind,
    repoRelTarget: string,
    principal: Principal,
    by: RuleChangeBy,
    verb?: Verb,
    keeps?: () => Promise<boolean>,
  ): Promise<AccessMutationResult> {
    const { target, pathInSpace } = this.targetOf(workspaceId, repoRelTarget);
    const who = await this.principalOf(principal);
    if (removesAdminRootWrite(kind, pathInSpace, principal, verb)) throw adminRootWriteRefusal();
    // A person who is an admin keeps write at the top through the floor.
    if (principal.kind === 'user' && touchesRootWrite(kind, pathInSpace, verb) && (await this.deps.accessControl.isAdmin(principal.email))) {
      throw adminRootWriteRefusal();
    }
    const verbs: readonly Verb[] = verb ? [verb] : KNOWN_VERBS;
    const done = await this.edit(by, target, who, 'deny', verb, (now) => [
      ...now.filter((word) => !verbs.includes(word.verb)),
      ...verbs.map((v) => ({ verb: v, deny: true })),
    ]);
    if (!done.changed) return { changed: false, nodeId: done.nodeId };

    if (await this.stillHasAccess(workspaceId, kind, repoRelTarget, principal, verb)) {
      await done.takeBack();
      throw new AccessMutationError(
        'The restriction had no effect: this person still has access here. Remove the grant at its source instead.',
        409,
        { kind: 'deny-ineffective' },
      );
    }
    await this.refuseUnlessKept(done, keeps);
    return { changed: true, nodeId: done.nodeId };
  }

  /**
   * Whether `principal` still holds the access a restriction was to take
   * away. A person is asked as the gates ask, so membership, `everyone` and
   * the Admin floor all count. A role, group or plugin holds access only by
   * being named, so its grant sources are the whole answer.
   */
  private async stillHasAccess(
    workspaceId: string,
    kind: TargetKind,
    repoRelTarget: string,
    principal: Principal,
    verb?: Verb,
  ): Promise<boolean> {
    const access = this.deps.accessControl;
    if (principal.kind === 'user') {
      const email = principal.email;
      const canOf: Record<Verb, () => Promise<boolean>> = {
        read: () => access.canRead(workspaceId, email, repoRelTarget),
        write: () => access.canWrite(workspaceId, email, repoRelTarget),
        download: () => access.canDownload(workspaceId, email, repoRelTarget),
        owner: () => access.canOwner(workspaceId, email, repoRelTarget),
      };
      const results = await Promise.all((verb ? [verb] : KNOWN_VERBS).map((v) => canOf[v]()));
      return results.some(Boolean);
    }
    const sources = await access.grantSources(workspaceId, kind, repoRelTarget, { kind: 'role', role: principal.role });
    return verb ? sources[verb] !== undefined : Object.keys(sources).length > 0;
  }
}

/**
 * What another module needs of the mutation service: to grant and to revoke.
 * Injected by the composition root, which owns the implementation.
 */
export type IAccessMutation = Pick<AccessMutationService, 'grant' | 'revoke'>;
