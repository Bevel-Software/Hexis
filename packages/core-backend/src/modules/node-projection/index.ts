/**
 * The nodes as a copy of git: every file of every space's default branch is
 * a row of `nodes`, kept equal to the repository commit by commit.
 */
export {
  FOLDER_NODE_KIND,
  NodeProjection,
  fileNodeKind,
  type NodeProjectionDeps,
  type ProjectedSpace,
  type ProjectionOutcome,
} from './node-projection.js';
export { projectedSpaces } from './projected-spaces.js';
// What a commit holds, for whoever else reads a default branch as the nodes do.
export { filesAt, headOf, type TreeFile } from './git-tree-reads.js';
export { NodesFollow, type NodesFollowDeps } from './nodes-follow.js';
