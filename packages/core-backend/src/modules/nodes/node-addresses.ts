import type { AuthUser } from '@bevel-software/platform-shared';
import { NodeRefusedError } from './node-path.js';

/**
 * Nodes outside any space, and how they are addressed.
 *
 * A node of a space is addressed by its path: `<Space>/<path>`. A node that
 * is in no space (a role, a group) is addressed `Nodes/<Kind>/<id>`: the
 * reserved first part, the node's kind, and the id made from its name. No
 * space can be named `Nodes`, so the two never collide.
 *
 * Which kinds can be addressed is a small registry ({@link AddressableKinds}).
 * A kind says how its nodes are listed, read and written, and who may: the
 * file tools (`node-address-tools.ts`) only translate a call into those
 * questions. A later kind (an agent, a workflow, a ticket) registers the
 * same way.
 */

/** The first part of the address of a node outside any space. */
export const NODE_ADDRESS_ROOT = 'Nodes';

/** The address of the node `id` of `kind`. */
export function nodeAddress(kind: string, id: string): string {
  return `${NODE_ADDRESS_ROOT}/${kind}/${id}`;
}

/** What a path under `Nodes` names: the root, a kind, or one node. */
export type NodeAddress =
  | { readonly level: 'root' }
  | { readonly level: 'kind'; readonly kind: string }
  | { readonly level: 'node'; readonly kind: string; readonly id: string };

/**
 * What `path` names as a node address, or null when it is not one: its
 * first part is not `Nodes`. A path below a node (`Nodes/role/admin/x`) is
 * under the reserved root and names nothing, so it is refused, not passed on.
 */
export function parseNodeAddress(path: string): NodeAddress | null {
  const parts = path.split('/').filter((part) => part !== '');
  if (parts[0] !== NODE_ADDRESS_ROOT) return null;
  if (parts.length === 1) return { level: 'root' };
  if (parts.length === 2) return { level: 'kind', kind: parts[1] };
  if (parts.length === 3) return { level: 'node', kind: parts[1], id: parts[2] };
  throw new NodeRefusedError(
    `"${path}" names nothing. A node outside a space is addressed ${NODE_ADDRESS_ROOT}/<kind>/<id>.`,
    404,
    'node-address-invalid',
  );
}

/** Who asks about a node, and how: an agent's write may be held to rules a person's is not. */
export interface NodeCaller {
  readonly user: AuthUser;
}

/**
 * A node outside any space, as its access is judged: the kind at the top of
 * its chain, and the nodes whose rules bear on it, outermost first, ending
 * with the node itself. A
 * node that stands alone names itself only. A ticket that follows its
 * workflow is judged by the workflow's kind, then the workflow's rules, then
 * its own; the nearest rule that says anything of the person decides.
 */
export interface NodeChain {
  readonly kind: string;
  readonly nodeIds: readonly [string, ...string[]];
}

/** One node in a listing of its kind. */
export interface ListedNode {
  readonly id: string;
  /** The size of its content, in bytes. */
  readonly size: number;
}

/**
 * One kind of node that can be addressed `Nodes/<kind>/<id>`. Who may is
 * asked first, of `mayRead` and `mayWrite`, by whoever serves the address
 * (`node-address-tools.ts`): `list` and `read` are called only for a caller
 * who may read. A write checks for itself what it may do, and refuses with a
 * sentence that says what to do. A kind that leaves `remove` out cannot have
 * its nodes deleted through the file tools.
 */
export interface AddressableKind {
  readonly kind: string;
  /** What nodes of the kind are called in a sentence: "Roles", "Groups". */
  readonly plural: string;
  /** Whether `caller` may read the nodes of this kind at all. */
  mayRead(caller: NodeCaller): Promise<boolean>;
  /** Whether `caller` may write nodes of this kind. */
  mayWrite(caller: NodeCaller): Promise<boolean>;
  /** The nodes of the kind. Called only for a caller who may read. */
  list(caller: NodeCaller): Promise<ListedNode[]>;
  /** A node's content as text, or null when there is no such node. Called only for a caller who may read. */
  read(id: string, caller: NodeCaller): Promise<string | null>;
  /**
   * Make the node's content `content`, or make the node when there is none.
   * Checks the content and who is asking, and refuses with the reason.
   * Answers the id the node has: a new node's id is made from its name.
   */
  write(id: string, content: string, caller: NodeCaller): Promise<{ created: boolean; id: string }>;
  /** Remove the node. */
  remove?(id: string, caller: NodeCaller): Promise<void>;
  /**
   * How the access of one node is judged, or null when there is no such
   * node. A kind that leaves this out has access set on the whole kind only;
   * one that has it answers in `list` and `read` only what the caller may
   * read (`IAccessControl.canOnNodes`).
   */
  chainOf?(id: string): Promise<NodeChain | null>;
}

/** The kinds that can be addressed, by name. */
export class AddressableKinds {
  // eslint-disable-next-line bevel/no-worker-local-state -- the kinds the build has, registered once by the composition root, the same on every worker
  private readonly kinds = new Map<string, AddressableKind>();

  register(kind: AddressableKind): void {
    if (this.kinds.has(kind.kind)) throw new Error(`the node kind "${kind.kind}" is registered twice`);
    this.kinds.set(kind.kind, kind);
  }

  get(kind: string): AddressableKind | null {
    return this.kinds.get(kind) ?? null;
  }

  all(): AddressableKind[] {
    return [...this.kinds.values()];
  }
}
