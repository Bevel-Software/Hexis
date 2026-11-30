---
'@bevel-software/platform-core-backend': minor
---

Several server-workers: one deployment can run N identical server processes behind its one port (`SERVER_WORKERS`, default 1), sharing their state through Postgres (`STATE_BACKEND`, `postgres` by default for more than one worker). A supervisor starts the workers, restarts one that dies, stops them gracefully on SIGTERM and replaces them one at a time on SIGHUP. One worker at a time holds the commit-worker lease and runs the jobs declared `once`; another takes over within seconds when it stops. `DB_POOL_MAX` sets each worker's database pool. Migration `0025_shared_state` adds the `shared_state` table. Responses carry `X-Server-Worker` when the process is one of several.

Setup and a gated boot are the deployment's, not one worker's: the knowledge-base startup phase runs one at a time across the workers and what its last run came to is one record that every worker reads (`shared-startup-phase.ts`). A setup screen saved through one worker opens every worker; a boot over an unreachable git host gates them all on one attempt, and the run that fixes it opens them all. The repository mode, the branch model and the folder names a save applies are applied on every worker (`shared/applied-everywhere.ts`).

What the workers must agree on is stored where all of them read it, and a signal only says that it changed: a signal that arrives late, twice or after a newer one starts a read and cannot set a worker back. A worker that missed signals, or whose read of such a record failed, reads it again until it has (`ISignal.follow`, retried by one job). The state the workers share goes through a database handle of its own, with a five-second limit on every statement; its connections are a quarter of `DB_POOL_MAX` (at least one) and the main pool has the rest, so a worker opens no more connections than `DB_POOL_MAX` and two.

Connections are accepted by whichever worker is free rather than handed out in turn (`NODE_CLUSTER_SCHED_POLICY=rr` puts taking turns back): with taking turns, a request that arrived as a worker was killed hung until its client gave up. The image starts `node` with tsx as its loader instead of the `tsx` launcher, which died of SIGHUP and stopped the container.

New for code built on the package:

- `@bevel-software/platform-core-backend/contracts/state/index.js`: `ISignal` (with `follow`, for a copy of shared state that must be kept right), `IKeyedLock`, `ISharedState` (stores and counters), `ILease`, `JobDeclaration`, with the lock order in `contracts/locks.js`. `CoreServices.state` holds this server-worker's implementations.
- `createDb(url, { statementTimeoutMs })`: a time limit on every statement of a handle. Off unless set.
- `@bevel-software/platform-core-backend/supervisor`: `runSupervisor`, `workersFromEnv`, `workerSizingFromEnv`.
- ESLint rule `bevel/no-worker-local-state` (`eslint.worker-state.js`) and the layer boundaries in `eslint.module-boundaries.js`.

Changed, and to be adapted by an overlay:

- `FileChangeNotifier.onFilesChanged(listener, audience)` and `VersionControlEventBus.onEmit(listener, audience)` take a required audience: `'every-worker'` for what each worker must do for itself (drop a cache, push to its browser streams), `'origin-worker'` for work that must happen once per change.
- A service's `invalidate()` now also tells the other workers; a listener that already runs on every worker calls `invalidateLocal()`.
- `AgentUploadStore` and `AgentDownloadStore` keep their records in shared stores: their methods are async, and both constructors require `shared` and `locks` (the deployment's, from `CoreServices.state`): one user's open tokens or requests are counted and the next one made in one step across workers. Both have `forgetUser(userId)`, which account erasure calls: an account's pending uploads and downloads go with it, records and bytes. Both constructors also require `accountExists(userId)`: an upload or a download is issued only for an account that still exists, so one being issued while its account is erased is removed by the erasure or refused. If the worker running an erasure dies before its last pass, each store's sweep (once a minute) removes what was left for an account that no longer exists.
- `FixedWindowRateLimiter` is async and needs a shared counter and a secret (stored keys are an HMAC under it, no longer a plain hash); `createAuthRoutes` requires `options.shared` and `options.attemptKeySecret`. An attempt that cannot be counted is answered 503 by the route.
- The shared store's contract is stricter: every write of a key (`set`, `setIfAbsent`, `delete`, `take`, `update`) takes the key's lock, so an `update` is never interleaved with another write of that key. The counter's window is judged by the database's clock.
- `CoreServices.tmpSweeper` and `TmpSweeper` are gone: the sweep is a job the workspace service declares. Timed work is declared through `jobs()` and registered on `state.jobs`, not started with `setInterval`.
- `CoreServices.whileCommitsHeld` stops commits on every worker: the calling worker takes the commit-worker lease over first, and is refused (`CommitsNotHeldError`, 503) if the holder does not hand over within two minutes.
- `KbStartupRunner.runAll(opts?)` takes `{ bootId, adoptRecent }`, and the runner takes `state` (locks, shared store, signal). A boot whose phase another worker of the same start already ran takes that run's result over, a failure included.
- `RepositorySource.takeEffect()` is async and waits for its listeners (`onTookEffect`), which record the mode for the other workers; `putInEffect(mode)` puts in effect a mode another worker did.
- `createEventsRoutes(bus, auth, delivery, state?)` takes the state services (`{ signal, shared }`) where it took the signal: a session's stream holder and focus are a shared record. Opening a stream or setting a focus answers 503 when that record cannot be written.
- `DeploymentSettingsService`: `reloaded()` is gone (a re-read is the signal's `follow`); the option `readThrough` names the handle the rows are read through.
- The server app's entry is a dispatcher: `apps/server/src/main.ts` starts the supervisor or one server-worker (`server-worker.ts`).

Fixed along the way: cached change-request lists are dropped as soon as a merge is recorded, not after the pull that follows it.

Faster for many agents connecting at once: the tool manual an agent's connection asks for is validated once for each different catalog and reused, not validated again for every caller (`GET /agent/utcp`, the internal manual, and an inline manual). The manual handed out is frozen.
