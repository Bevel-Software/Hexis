import cluster from 'node:cluster';
import { fileURLToPath } from 'node:url';
import {
  envWithFile,
  runSupervisor,
  schedulingPolicyFromEnv,
  workersFromEnv,
} from '@bevel-software/platform-core-backend/supervisor';

/**
 * The process's entry. One of two things runs here, decided before anything
 * of the application is loaded:
 *
 *   - A SERVER-WORKER (`./server-worker.ts`): the whole application, serving
 *     requests. A deployment of one worker is just this, as it always was.
 *   - The SUPERVISOR: with `SERVER_WORKERS` above 1, the process that was
 *     started is the parent. It forks that many server-workers (each runs
 *     this same file and takes the branch above), shares the port among
 *     them, and starts another when one dies. It loads the supervisor's few
 *     files and its logger, never the application.
 *
 * See docs/configuration.md, "Several server-workers".
 */
// With the repository's `.env` under the environment: the application loads
// that file for itself (`core-config.ts`), but only once it is loaded, which
// is after this decision. Read here too, a worker count written only in the
// file starts that many workers, and the supervisor and each worker's own
// configuration read the same number.
const env = envWithFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
const { workers } = workersFromEnv(env);

if (workers > 1 && cluster.isPrimary) {
  // Loaded here and not at the top: pino is the one dependency the parent
  // needs, and it is not needed by a worker until its own entry asks for it.
  const { createPinoLogger } = await import('./logging.js');
  const log = createPinoLogger().child({ module: 'supervisor' });
  // WHO ACCEPTS A CONNECTION. The workers share the listening socket and
  // whichever is free accepts (`SCHED_NONE`), rather than this process
  // accepting and handing each connection to the next worker in turn
  // (`SCHED_RR`, Node's default outside Windows). Two reasons:
  //
  //   - A worker that dies takes nothing with it but its own connections.
  //     Handing over is a message the worker must answer, and Node neither
  //     closes nor passes on a connection whose worker died before
  //     answering: a request that arrived in the instant a worker was killed
  //     hung until its client gave up (found by the kill test in
  //     `server-workers.pg.test.ts`, which waited a minute on it).
  //   - A worker busy in a long piece of work is not given more. Taking
  //     turns hands it the next connection all the same, which then waits
  //     behind that work while other workers are idle.
  //
  // What it costs is an even spread while there is little to do: the
  // operating system gives a connection to whichever worker wakes first, so
  // two of four may take most of a quiet hour. Under load every worker
  // accepts as soon as it is free. `NODE_CLUSTER_SCHED_POLICY=rr` (Node's
  // own variable) puts taking turns back.
  //
  // Named in the process's environment, Node has already taken it. Named
  // only in the `.env` file, Node never saw it, so it is applied here.
  if (!process.env.NODE_CLUSTER_SCHED_POLICY) {
    cluster.schedulingPolicy = schedulingPolicyFromEnv(env) === 'rr' ? cluster.SCHED_RR : cluster.SCHED_NONE;
  }
  runSupervisor({
    workers,
    cluster,
    process,
    log: {
      info: (message, fields) => log.info(message, fields),
      warn: (message, fields) => log.warn(message, fields),
      error: (message, fields) => log.error(message, fields),
    },
  });
} else {
  await import('./server-worker.js');
}
