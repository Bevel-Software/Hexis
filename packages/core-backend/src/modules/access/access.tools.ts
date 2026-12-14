/**
 * The agent's two access tools: `get_access` reads who holds each verb on a
 * path or on `Nodes/<Kind>`, and `set_access` grants, revokes or denies one
 * verb for one principal there. `set_access` follows the Share dialog's
 * policy (`access-change.ts`): the same gate, the same refusals, the same
 * service and record of the change.
 *
 * Access applies on every branch at once, so neither tool takes a branch: a
 * call runs on the default branch of the repository the path is in. A path
 * that only a draft has is answered with the publish-first sentence. A
 * target the caller may not read is refused with one sentence, whether it
 * exists or not.
 */
import type { AuthUser } from '@bevel-software/platform-shared';
import { workspaceIdForBranch } from '../../shared/workspace-id.js';
import { FOLDER_KIND, KIND_NODE_KIND, SPACE_KIND, ruleHolderText, type IAccessRules } from '../access-index/index.js';
import { KNOWN_VERBS, canonicalRoleName, isBuiltInPrincipal, toKbRelative, type Verb } from '../access-model/index.js';
import { parseNodeAddress } from '../nodes/index.js';
import { assertGrantable, assertMayChangeRules, changeBy, principalFromEntry, storedPrincipal } from './access-change.js';
import type { IAccessControl } from './access-control.interface.js';
import { AccessMutationError, PUBLISH_FIRST_MESSAGE, mayChangeRules, type AccessMutationService, type TargetKind } from './access-mutation.service.js';
import { accessRoster, resolveAccessView, type RosterEntry } from './access-view.js';

export interface AccessToolsDeps {
  readonly accessControl: IAccessControl;
  readonly mutation: Pick<AccessMutationService, 'nodeAt' | 'grant' | 'revoke' | 'denyHere' | 'changeOnKind'>;
  readonly rules: Pick<IAccessRules, 'snapshot'>;
  readonly kbDirName: string;
  /** The kinds addressed as `Nodes/<Kind>`. A kind not here is answered as one the caller may not read. */
  readonly kinds: (kind: string) => boolean;
}

/** One holder of one verb, as the tools answer it. */
export interface AccessHolder {
  /** As an `access.md` spells it: `role/<Name>`, `group/<Name>`, `Name <email>`, `plugin/<id>/<verb>`, `everyone`, `Agents`. */
  readonly principal: string;
  /** `this item`, `folder above` (with `path`), or `implied` when no rule names it here. */
  readonly from: 'this item' | 'folder above' | 'implied';
  readonly path?: string;
}

export interface AccessAnswer {
  readonly path: string;
  readonly target: 'folder' | 'file' | 'kind';
  readonly read: AccessHolder[];
  readonly write: AccessHolder[];
  readonly download: AccessHolder[];
  readonly owner: AccessHolder[];
  /** Principals a rule on this item denies, spelled `deny <principal>`. */
  readonly denied: string[];
  /** Whether the caller may change this access with `set_access`. */
  readonly mayChange: boolean;
}

export type AccessAction = 'grant' | 'revoke' | 'deny';

/** The refusal for a target the caller may not read: the same words whether it exists or not. */
function notReadable(path: string): AccessMutationError {
  return new AccessMutationError(`You cannot read "${path}", so you cannot see or change its access.`, 403, { kind: 'not-readable', path });
}

const verbLists = (): Record<Verb, AccessHolder[]> => ({ read: [], write: [], download: [], owner: [] });

/** A person as the file spells one: their name, or the part of the address before the `@`. */
function personText(name: string | undefined, email: string): string {
  return ruleHolderText({ kind: 'person', name: null, email, displayName: name ?? null }) ?? email;
}

/** A holder of the roster, spelled as the file spells it. */
function rosterPrincipal(entry: RosterEntry): string {
  if (entry.kind === 'person') return personText(entry.name, entry.email ?? '');
  if (entry.kind === 'group') return `group/${entry.name}`;
  if (entry.kind === 'plugin') return `plugin/${entry.name}`;
  return isBuiltInPrincipal(canonicalRoleName(entry.name)) ? entry.name : `role/${entry.name}`;
}

export function createAccessTools(deps: AccessToolsDeps) {
  const { accessControl, mutation, rules, kbDirName } = deps;
  const toWs = (rel: string): string => (rel ? `${kbDirName}/${rel}` : kbDirName);

  /** The kind a `Nodes/<Kind>` address names; null for any other path. A single node's address is refused. */
  const kindOf = (path: string): string | null => {
    const rel = toKbRelative(path, kbDirName);
    if (rel === null) return null;
    const address = parseNodeAddress(rel);
    if (address === null) return null;
    if (address.level === 'kind') return address.kind;
    throw new AccessMutationError(`Access is set on a whole kind of node: name "${kbDirName}/Nodes/<Kind>", such as "${kbDirName}/Nodes/role".`, 400, { kind: 'not-a-kind', path });
  };

  /** The repository path of a workspace path, refused when it is outside the repository. */
  const repoPath = (path: string): string => {
    const rel = path === kbDirName ? '' : toKbRelative(path, kbDirName);
    if (rel === null) throw new AccessMutationError(`"${path}" is outside the \`${kbDirName}/\` repository, so it has no access rules.`, 400, { kind: 'outside-repository', path });
    return rel;
  };

  /** Whether the caller may read a kind's nodes. An unknown kind reads as one they may not. */
  const mayReadKind = async (email: string, kind: string): Promise<boolean> => deps.kinds(kind) && (await accessControl.canOnKind(email, kind, 'read'));
  const mayChangeKind = async (email: string, kind: string): Promise<boolean> =>
    (await accessControl.isAdmin(email)) || (await accessControl.canOnKind(email, kind, 'write'));

  /** Where a readable path's rules stand: refused when only a draft has it. */
  const targetKindOf = async (workspaceId: string, rel: string): Promise<TargetKind> => {
    const node = await mutation.nodeAt(workspaceId, rel);
    if (!node) throw new AccessMutationError(PUBLISH_FIRST_MESSAGE, 409, { kind: 'publish-first' });
    return node.kind === FOLDER_KIND || node.kind === SPACE_KIND ? 'folder' : 'file';
  };

  async function kindAnswer(path: string, kind: string, email: string): Promise<AccessAnswer> {
    if (!(await mayReadKind(email, kind))) throw notReadable(path);
    const lists = verbLists();
    const denied: string[] = [];
    for (const rule of (await rules.snapshot()).rules) {
      if (rule.node.kind !== KIND_NODE_KIND || rule.node.name !== kind) continue;
      const who = ruleHolderText(rule.principal);
      if (who === null) continue;
      if (rule.deny) denied.push(`deny ${who}`);
      else lists[rule.verb].push({ principal: who, from: 'this item' });
    }
    return { path, target: 'kind', ...lists, denied: [...new Set(denied)].sort(), mayChange: await mayChangeKind(email, kind) };
  }

  /** `get_access`: `args.path` is a workspace path of the default branch `args.branch`. */
  async function getAccess(args: { path: string; branch: string }, user: AuthUser): Promise<AccessAnswer> {
    const kind = kindOf(args.path);
    if (kind !== null) return kindAnswer(args.path, kind, user.email);
    const rel = repoPath(args.path);
    const workspaceId = workspaceIdForBranch(args.branch);
    if (!(await accessControl.canRead(workspaceId, user.email, rel))) throw notReadable(args.path);
    const target = await targetKindOf(workspaceId, rel);
    const view = await resolveAccessView(accessControl, workspaceId, rel, user.email, target);
    const roster = accessRoster(view, target, rel);
    // One spelling per person: the directory's name, as the holder lists carry
    // it. A deny line carries only the name that was typed, which another
    // answer would spell otherwise.
    const names = new Map<string, string>();
    for (const verb of KNOWN_VERBS) for (const e of roster[verb]) if (e.kind === 'person' && e.email && e.name) names.set(e.email, e.name);
    const lists = verbLists();
    for (const verb of KNOWN_VERBS) {
      for (const entry of roster[verb]) {
        const nearest = entry.sources[0];
        const principal = rosterPrincipal(entry);
        lists[verb].push(
          !nearest
            ? { principal, from: 'implied' }
            : nearest.inherited
              ? { principal, from: 'folder above', path: toWs(nearest.path) }
              : { principal, from: 'this item' },
        );
      }
    }
    const denied = [
      ...view.deniedHere.principals.map((p) => `deny ${rosterPrincipal({ kind: p.kind, name: p.name, sources: [] })}`),
      ...view.deniedHere.users.map((u) => `deny ${personText(names.get(u.email), u.email)}`),
    ];
    return {
      path: args.path,
      target,
      ...lists,
      denied: [...new Set(denied)].sort(),
      mayChange: await mayChangeRules(accessControl, workspaceId, user.email, rel),
    };
  }

  /** `set_access`: one verb for one principal, as the Share dialog changes it. Answers the access afterwards. */
  async function setAccess(
    args: { path: string; branch: string; action: AccessAction; verb: Verb; principal: string },
    user: AuthUser,
  ): Promise<AccessAnswer & { changed: boolean }> {
    const { action, verb } = args;
    const named = principalFromEntry(args.principal);
    const by = changeBy(accessControl, user);
    const kind = kindOf(args.path);
    if (kind !== null) {
      if (!(await mayReadKind(user.email, kind))) throw notReadable(args.path);
      if (!(await mayChangeKind(user.email, kind))) {
        throw new AccessMutationError(`Only an Admin, or whoever may write ${args.path}, changes its access.`, 403, { kind: 'access-denied', path: args.path });
      }
      if (action === 'grant') await assertGrantable(accessControl, workspaceIdForBranch(args.branch), user.email, named, verb);
      const { changed } = await mutation.changeOnKind(kind, action, verb, storedPrincipal(named), by);
      return { ...(await kindAnswer(args.path, kind, user.email)), changed };
    }
    const rel = repoPath(args.path);
    const workspaceId = workspaceIdForBranch(args.branch);
    if (!(await accessControl.canRead(workspaceId, user.email, rel))) throw notReadable(args.path);
    await assertMayChangeRules(accessControl, workspaceId, user.email, rel);
    const target = await targetKindOf(workspaceId, rel);
    if (action === 'grant') await assertGrantable(accessControl, workspaceId, user.email, named, verb);
    const principal = storedPrincipal(named);
    let changed: boolean;
    if (action === 'grant') changed = (await mutation.grant(workspaceId, target, rel, verb, principal, by)).changed;
    else if (action === 'deny') changed = (await mutation.denyHere(workspaceId, target, rel, principal, by, verb)).changed;
    else {
      changed = (await mutation.revoke(workspaceId, target, rel, principal, by, verb)).changed;
      if (!changed) {
        // Nothing here named them: a grant that stays comes from a folder above.
        const sources = await accessControl.grantSources(workspaceId, target, rel, principal.kind === 'user' ? { kind: 'user', email: principal.email } : { kind: 'role', role: principal.role });
        const above = (sources[verb] ?? []).find((source) => source.kind === 'ancestor');
        if (above) {
          throw new AccessMutationError(
            `This access comes from the folder "${toWs(above.path)}". Revoke it there, or deny it here with the action "deny".`,
            409,
            { kind: 'inherited', path: toWs(above.path) },
          );
        }
      }
    }
    return { ...(await getAccess(args, user)), changed };
  }

  return { getAccess, setAccess };
}
