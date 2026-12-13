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
export { DbNodeStore } from './node.store.js';
export { DbNodeVersionStore } from './node-version.store.js';
export { DbEdgeStore } from './edge.store.js';
