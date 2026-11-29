import cluster from 'node:cluster';
import { runSupervisor, workersFromEnv } from '@bevel-software/platform-core-backend/supervisor';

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
const { workers } = workersFromEnv();

if (workers > 1 && cluster.isPrimary) {
  // Loaded here and not at the top: pino is the one dependency the parent
  // needs, and it is not needed by a worker until its own entry asks for it.
  const { createPinoLogger } = await import('./logging.js');
  const log = createPinoLogger().child({ module: 'supervisor' });
  // Connections are handed to the workers in turn on every platform (the
  // default leaves it to the operating system on Windows).
  cluster.schedulingPolicy = cluster.SCHED_RR;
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
