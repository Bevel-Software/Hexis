---
'@bevel-software/platform-core-backend': minor
---

Several server-workers: one deployment can run N identical server processes behind its one port (`SERVER_WORKERS`, default 1), sharing their state through Postgres (`STATE_BACKEND`, `postgres` by default for more than one worker). A supervisor starts the workers, restarts one that dies, stops them gracefully on SIGTERM and replaces them one at a time on SIGHUP. One worker at a time holds the commit-worker lease and runs the jobs declared `once`; another takes over within seconds when it stops. `DB_POOL_MAX` sets each worker's database pool. Migration `0025_shared_state` adds the `shared_state` table. Responses carry `X-Server-Worker` when the process is one of several.

New for code built on the package:

- `@bevel-software/platform-core-backend/contracts/state/index.js`: `ISignal`, `IKeyedLock`, `ISharedState` (stores and counters), `ILease`, `JobDeclaration`, with the lock order in `contracts/locks.js`. `CoreServices.state` holds this server-worker's implementations.
- `@bevel-software/platform-core-backend/supervisor`: `runSupervisor`, `workersFromEnv`, `workerSizingFromEnv`.
- ESLint rule `bevel/no-worker-local-state` (`eslint.worker-state.js`) and the layer boundaries in `eslint.module-boundaries.js`.

Changed, and to be adapted by an overlay:

- `FileChangeNotifier.onFilesChanged(listener, audience)` and `VersionControlEventBus.onEmit(listener, audience)` take a required audience: `'every-worker'` for what each worker must do for itself (drop a cache, push to its browser streams), `'origin-worker'` for work that must happen once per change.
- A service's `invalidate()` now also tells the other workers; a listener that already runs on every worker calls `invalidateLocal()`.
- `AgentUploadStore` and `AgentDownloadStore` keep their records in shared stores: their methods are async, and their constructors need `shared` (and `locks` for downloads).
- `FixedWindowRateLimiter` is async and needs a shared counter; `createAuthRoutes` requires `options.shared`.
- `CoreServices.tmpSweeper` and `TmpSweeper` are gone: the sweep is a job the workspace service declares. Timed work is declared through `jobs()` and registered on `state.jobs`, not started with `setInterval`.
- `CoreServices.whileCommitsHeld` stops commits on every worker: the calling worker takes the commit-worker lease over first, and is refused (`CommitsNotHeldError`, 503) if the holder does not hand over within two minutes.
- The server app's entry is a dispatcher: `apps/server/src/main.ts` starts the supervisor or one server-worker (`server-worker.ts`).

Fixed along the way: cached change-request lists are dropped as soon as a merge is recorded, not after the pull that follows it.
