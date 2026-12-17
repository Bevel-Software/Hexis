/**
 * The nodes: every file of every space's default branch, the nodes outside
 * any space, their earlier versions and the links between them. Consumers
 * depend on the interfaces; the composition root builds the `Db*` stores.
 */
export type {
  CreateNodeInput,
  EdgeRecord,
  IEdgeStore,
  INodeStore,
  INodeVersionStore,
  ListUnderOptions,
  NodeOutline,
  NodePage,
  NodePatch,
  NodeRecord,
  NodeVersionRecord,
  NodeVersionSnapshot,
  NodeVersionSummary,
  UpsertFileInput,
  UpsertFileResult,
} from './nodes.contract.js';
export { NodeRefusedError, assertNodePath, nodePathProblem } from './node-path.js';
// Nodes outside any space: their addresses, and the kinds that can be addressed.
export {
  AddressableKinds,
  NODE_ADDRESS_ROOT,
  nodeAddress,
  parseNodeAddress,
  type AddressableKind,
  type ListedNode,
  type NodeAddress,
  type NodeCaller,
  type NodeChain,
} from './node-addresses.js';
export { DbNodeStore } from './node.store.js';
export { DbNodeVersionStore } from './node-version.store.js';
export { DbEdgeStore } from './edge.store.js';
export { NodeRetention, versionRetentionDaysFrom } from './node-retention.js';
