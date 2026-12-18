/**
 * The nodes as a copy of git: every file of every space's default branch is
 * a row of `nodes`, kept equal to the repository commit by commit.
 */
export {
  FOLDER_NODE_KIND,
  NodeProjection,
  fileNodeInput,
  fileNodeKind,
  withItsId,
  type NodeProjectionDeps,
  type ProjectedSpace,
  type ProjectionOutcome,
} from './node-projection.js';
export { projectedSpaces } from './projected-spaces.js';
// What a commit holds, for whoever else reads a default branch as the nodes do.
export { filesAt, headOf, type TreeFile } from './git-tree-reads.js';
export { NodesFollow, type NodesFollowDeps } from './nodes-follow.js';
// An id two Markdown files declare: the later one gets a number written in.
export { IdRepair, type IdRepairDeps, type TakenId } from './id-repair.js';
