/**
 * Requests for access: someone asks for a verb on a file or folder, and
 * whoever may change its rules answers. A request is a row. Approving it
 * writes the rule in the same transaction, and the access applies at once.
 * The same service answers the Manage access dialog's requests, a skill
 * page's "Request write access" and a plugin's "Subscribe".
 */
import type { AuthUser } from '@bevel-software/platform-shared';
import { repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';
import type { AccessRequestRecord, AccessVerb, IAccessRequestStore, IAccessRules, RuleNode } from '../access-index/index.js';
import type { SpaceView } from '../spaces/index.js';
import type { IAccessControl } from './access-control.interface.js';
import { AccessMutationError, PUBLISH_FIRST_MESSAGE, mayChangeRules } from './access-mutation.service.js';
import { inSpace } from './creator-access.js';

/** The optional note a requester may attach, in characters. */
export const REQUEST_NOTE_MAX = 500;

/** What the requester sees of their own request on one item. */
export interface AccessRequestStatus {
  state: 'none' | 'pending' | 'not-accepted';
  verb?: AccessVerb;
  /** The request's id, when there is one. */
  id?: string;
}

/** One pending request, as the people who answer it see it. */
export interface AccessRequestSummary {
  id: string;
  requesterName: string;
  requesterEmail: string;
  verb: AccessVerb;
  createdAt: string;
  note?: string;
}

export interface AccessRequestsDeps {
  readonly store: IAccessRequestStore;
  readonly rules: Pick<IAccessRules, 'nodeAt' | 'write'>;
  readonly accessControl: Pick<IAccessControl, 'canWrite' | 'canRead' | 'isAdmin' | 'rulesChanged' | 'isBot'>;
  readonly spaces: () => readonly SpaceView[];
}

export class AccessRequestsService {
  constructor(private readonly deps: AccessRequestsDeps) {}

  /** The node a request on this path is about. Refused when the main branch holds nothing there. */
  private async nodeOf(workspaceId: string, repoRelPath: string): Promise<RuleNode> {
    const at = inSpace(this.deps.spaces(), repositoryKeyOfWorkspaceId(workspaceId), repoRelPath);
    const node = at ? await this.deps.rules.nodeAt({ spaceId: at.space.id, path: at.path }) : null;
    if (!node) throw new AccessMutationError(PUBLISH_FIRST_MESSAGE, 409, { kind: 'publish-first' });
    return node;
  }

  /** Whether `email` may answer requests on this path: whoever may change its rules. */
  async mayAnswer(workspaceId: string, email: string, repoRelPath: string): Promise<boolean> {
    return mayChangeRules(this.deps.accessControl, workspaceId, email, repoRelPath);
  }

  /** Ask for `verb` on a path. Asking again while the request is pending answers the same request. */
  async open(input: { user: AuthUser; workspaceId: string; path: string; verb: AccessVerb; note?: string }): Promise<{ id: string; verb: AccessVerb }> {
    const node = await this.nodeOf(input.workspaceId, input.path);
    const record = await this.deps.store.open({
      requesterEmail: input.user.email,
      requesterName: input.user.name,
      nodeId: node.id,
      verb: input.verb,
      note: input.note,
    });
    return { id: record.id, verb: record.verb };
  }

  /** The requester's own request on a path: pending, not accepted, or none. */
  async status(user: AuthUser, workspaceId: string, path: string): Promise<AccessRequestStatus> {
    const at = inSpace(this.deps.spaces(), repositoryKeyOfWorkspaceId(workspaceId), path);
    const node = at ? await this.deps.rules.nodeAt({ spaceId: at.space.id, path: at.path }) : null;
    if (!node) return { state: 'none' };
    const [latest] = await this.deps.store.ofRequester(user.email, node.id);
    if (!latest || latest.status === 'approved') return { state: 'none' };
    return { state: latest.status === 'pending' ? 'pending' : 'not-accepted', verb: latest.verb, id: latest.id };
  }

  /** The node ids the requester has a pending request on. */
  async pendingNodesOf(email: string): Promise<Map<string, AccessRequestRecord>> {
    return new Map((await this.deps.store.pendingOf(email)).map((record) => [record.nodeId, record]));
  }

  /** The node at a path, or null: for a caller that matches {@link pendingNodesOf}. */
  async nodeIdAt(workspaceId: string, path: string): Promise<string | null> {
    const at = inSpace(this.deps.spaces(), repositoryKeyOfWorkspaceId(workspaceId), path);
    return at ? ((await this.deps.rules.nodeAt({ spaceId: at.space.id, path: at.path }))?.id ?? null) : null;
  }

  /** The pending requests on a path, oldest first. The caller has checked {@link mayAnswer}. */
  async list(workspaceId: string, path: string): Promise<AccessRequestSummary[]> {
    const at = inSpace(this.deps.spaces(), repositoryKeyOfWorkspaceId(workspaceId), path);
    const node = at ? await this.deps.rules.nodeAt({ spaceId: at.space.id, path: at.path }) : null;
    if (!node) return [];
    return (await this.deps.store.pendingOn(node.id)).map((record) => ({
      id: record.id,
      requesterName: record.requesterName,
      requesterEmail: record.requesterEmail,
      verb: record.verb,
      createdAt: record.createdAt.toISOString(),
      ...(record.note ? { note: record.note } : {}),
    }));
  }

  /**
   * Answer a pending request on a path. Approving writes the rule and marks
   * the request in one transaction. False when the request is not a pending
   * one on this path. The caller has checked {@link mayAnswer}.
   */
  async decide(actor: AuthUser, workspaceId: string, path: string, id: string, answer: 'approved' | 'declined'): Promise<boolean> {
    const node = await this.nodeOf(workspaceId, path);
    const record = await this.deps.store.byId(id);
    if (!record || record.nodeId !== node.id || record.status !== 'pending') return false;
    if (answer === 'declined') return this.deps.store.decide(id, 'declined', actor.id);
    const by = { userId: actor.id, bot: this.deps.accessControl.isBot(actor.email) ? actor.email : null };
    const { value, nodeIds } = await this.deps.rules.write(by, async (writer) => {
      if (!(await this.deps.store.decide(id, 'approved', actor.id, writer.tx ?? undefined))) return false;
      const word = { verb: record.verb, deny: false };
      const done = await writer.edit({
        target: node.kind === 'space' ? { spaceId: node.id, path: '' } : { spaceId: node.spaceId!, path: node.path! },
        principal: { kind: 'person', email: record.requesterEmail, displayName: record.requesterName },
        next: (now) => (now.some((held) => held.verb === word.verb && !held.deny) ? now : [...now, word]),
        action: 'grant',
        verb: record.verb,
      });
      if (!done.ok) throw new AccessMutationError(PUBLISH_FIRST_MESSAGE, 409, { kind: 'publish-first' });
      return true;
    });
    if (nodeIds.length > 0) this.deps.accessControl.rulesChanged(nodeIds);
    return value;
  }
}

/** What another module needs of the requests. */
export type IAccessRequests = Pick<AccessRequestsService, 'open' | 'status' | 'list' | 'decide' | 'mayAnswer' | 'pendingNodesOf' | 'nodeIdAt'>;
