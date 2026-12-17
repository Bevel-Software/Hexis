/**
 * A change request made in Hexis, mirrored as a pull request (a merge request
 * on GitLab) on the git host of its repository: GitHub, GitLab or Azure
 * DevOps. A repository mirrors when its `cr_mirror` setting names a host and
 * it is edited on both sides. Comments, reviews, approvals and checks are not
 * mirrored in either direction.
 */
export type {
  ChangeRequestMirrorKey,
  ChangeRequestMirrorLink,
  ChangeRequestMirrorPatch,
  ChangeRequestMirrorRecord,
  HostOutcomes,
  HostPullRequest,
  HostPullRequestState,
  IChangeRequestMirrorStore,
  IChangeRequestReader,
  IPullRequestHost,
  MirroredChangeRequest,
  MirroredRepository,
  OpenPullRequestInput,
  PullRequestText,
} from './change-request-mirror.contract.js';
export { ChangeRequestMirror, MERGED_GRACE_MS, type ChangeRequestMirrorDeps } from './change-request-mirror.service.js';
export { DbChangeRequestMirrorStore } from './change-request-mirror.store.js';
export { DbChangeRequestReader } from './change-request-reader.js';
export { PullRequestHostError, type HostFailureKind } from './host-http.js';
export { pullRequestHostFor, type PullRequestHostTarget } from './pull-request-hosts.js';
