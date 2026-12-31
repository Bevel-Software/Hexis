/**
 * What the access module offers the other modules: the contract of the access
 * service — who may read, write and own what. The implementation is wired by
 * the composition root.
 */
export type { IAccessControl } from './access-control.interface.js';
export type { AppRole, Capability } from './capability-registry.js';
export { CREATE_SPACES_ROLE } from './capability-registry.js';
// Reached by other modules; exported here so they stop importing the files.
export type { AccessDecisionSource, AccessTargetKind, HolderChange, HolderChanges, HolderList } from './access-control.interface.js';
export type { AccessMutationService, IAccessMutation, TargetKind } from './access-mutation.service.js';
// Who may change the rules of a path: the one rule every surface asks.
export { mayChangeRules } from './access-mutation.service.js';
// For a distribution that keeps files of its own as nodes: the rules such a file was under in git.
export { rulesOfFile, type FileRule } from './access-import.js';
export type { AccessRequestsService, AccessRequestSummary, IAccessRequests } from './access-requests.service.js';
export { accessRoster, resolveAccessView } from './access-view.js';
// What the agent's `get_access` and `set_access` run.
export { createAccessTools, type AccessAction, type AccessAnswer, type AccessToolsDeps } from './access.tools.js';
export { sendError } from './admin-route-helpers.js';
export { DIRECTORY_SYNC_BOT_EMAIL } from './directory-sync-bot.js';
export type { UserAccessRemovalService } from './user-access-removal.service.js';
