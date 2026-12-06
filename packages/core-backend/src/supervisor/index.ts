/**
 * The supervisor: the parent process that starts the server-workers of a
 * deployment and keeps them running.
 *
 * This entry imports nothing of the application (no service, no database
 * driver, no route), on purpose and by rule: a shell reaches it through
 * `@bevel-software/platform-core-backend/supervisor`, so the parent process
 * loads these few files and nothing else of the package.
 */
export {
  runSupervisor,
  type ClusterLike,
  type SupervisorLog,
  type SupervisorOptions,
  type SupervisorProcess,
  type WorkerLike,
} from './supervisor.js';
export {
  envWithFile,
  schedulingPolicyFromEnv,
  workerSizingFromEnv,
  workersFromEnv,
  type StateBackend,
  type WorkerSizing,
} from './workers-env.js';
