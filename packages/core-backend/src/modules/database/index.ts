/**
 * What the database module offers the other modules. A consumer outside the
 * module imports from here, never from the files: they are the module's own
 * layout and free to move. Export what another module needs; nothing more.
 */
import type { Database } from './connection.js';

export type { Database } from './connection.js';
/**
 * What a store runs its statements on: the database handle, or a transaction
 * of it. A store method that takes one can be composed with others in the
 * caller's transaction.
 */
export type DbExecutor = Pick<Database, 'select' | 'selectDistinct' | 'insert' | 'update' | 'delete' | 'execute' | 'transaction'>;
export { accessHeadSeeds, deploymentSettings } from './core-schema.js';
export { pgErrorCode } from './pg-error.js';
export { agentConnections, agentEvents, atlassianAccountLinks, changeRequests, draftReviewBaselines, draftSaves, externalApiKeys, fileLocks, githubFacadeCodes, githubFacadeIdentity, oauthAuthCodes, oauthClients, oauthTokens, pendingCommits, pluginJoinRequests, prFileApprovals, prMergeLog, secrets, users } from './schema.js';
export { changeRequestMirrors } from './schema.js';
export { accessGrants, changeQueue, changeQueueItems, edges, nodeVersions, nodes, principalMembers, principals, repositories, spaces } from './schema.js';
