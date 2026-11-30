# Architecture Ground Rules

## 1. Modular Domain-Driven Design

The codebase is organized by **domain**, not by technical layer. Each domain module owns its models, interfaces, and implementations.

```
packages/
  shared/            # cross-cutting contracts (IWorkspaceService, git/auth/version-control types)
  core-backend/
    src/modules/
      workspace/     # branches, files, the file readers behind read_file/grep
      access/        # roles, groups, access rules
      auth/          # sessions, OIDC, rate limiting
      mcp/           # the agent tool surface
      skills/        # the skill catalog
      ...
  core-frontend/     # the web app
  mcp-core/          # the transport-agnostic MCP surface, shared by the hosted proxy and hexis-mcp
  hexis-mcp/         # the local MCP server
```
(Abridged — `packages/core-backend/src/modules/` holds one folder per domain.)

A domain module **never** reaches into another module's internals. All cross-module communication goes through exported interfaces. (This is the rule new code is held to; the tree is not there yet everywhere — the access module still takes the concrete `WorkspaceService` from the workspace module, and moving it onto `IWorkspaceService` is an open migration, not a reason to add another such import.)

## 2. Contracts First — Interfaces Over Implementations

All business logic is defined as **interfaces** before any implementation is written.

```ts
// Define the contract (packages/core-backend/src/modules/workspace/file-readers/file-reader.ts) —
// an EXCERPT: the real interface also names the file kind, whether the
// text is editable, and the edit and stat hooks. Read the file before
// implementing it; `implements FileReader` on this excerpt does not compile.
interface FileReader {
  readonly extensions: readonly string[];
  read(bytes: Buffer, path: string): Promise<ReadResult>;
  greppableText?(bytes: Buffer, path: string): Promise<string | null>;
}

// Implement separately, one class per kind of file
class DocumentReader implements FileReader { ... }
class ImageReader implements FileReader { ... }
```

- Every service, repository, and use-case exposes an interface (`IWorkspaceService`, `IAccessControl`, `FileReader`).
- Consumers depend on the interface, never the concrete class.
- This applies to per-format capabilities too: `read_file` and `grep` dispatch through `FileReaderRegistry` and never name a format; adding one is a new `FileReader`, not a new branch in the tools.

## 3. Data Classes — Controlled Access

Domain data is encapsulated in **data classes** with private fields. Public methods return data in the format the caller actually needs — no leaking internal structure.

```ts
// modules/auth/rate-limit.ts
class FixedWindowRateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly max: number, private readonly windowMs: number) {}

  // Answers the caller's question — "is this attempt allowed?" — not the map
  consume(key: string): boolean { ... }

  // A successful login clears the window; nobody edits `hits` from outside
  reset(key: string): void { ... }
}
```

- Fields are **private** by default.
- Expose purpose-specific accessors, not generic getters.
- If a caller needs data in a particular shape, the data class provides a method for that shape.

## 4. Dependency Injection

All dependencies are **injected**, never instantiated inline.

```ts
// Good — dependencies are injected (packages/core-backend/src/modules/access/access-control.service.ts).
// Type them as the CONTRACT: `IWorkspaceService`, not the class. (The real
// service still says `WorkspaceService` here — see the note under §1 — and
// that is the exception to migrate, not the shape to copy.)
class AccessControlService implements IAccessControl {
  constructor(
    private readonly workspaceService: IWorkspaceService,
    private readonly kbDirName: string,
    private readonly disk: ITreeWalker,
  ) {}
}

// Bad — hardcoded dependency
class AccessControlService {
  private workspaceService = new WorkspaceService(...);
}
```

- Use constructor injection as the default.
- A composition root wires everything together at app startup: `createCoreServices()` in `packages/core-backend/src/core/create-core-services.ts` constructs every service once and hands each its collaborators.
- This makes every component testable in isolation — swap real services for test doubles via the same interface.
- What one knowledge base is called (its checkout folder, branch model and folder layout) is a value too: the `KbContext` in `packages/core-backend/src/shared/kb-context.ts`, built once by the composition root and injected wherever a `kbDirName` string used to go. The shared package's live bindings (`DEFAULT_BRANCH`, `PLUGINS_DIR`, `currentKbLayout()`, …) are the browser's copy of those facts; an ESLint rule keeps the server packages off them, because a process that hosts several knowledge bases has no single value to put there. Read the context's getters inside method bodies, never copy them into fields: a fresh deployment gets its branch model from the setup screen after the graph is built.

## 5. State — Nothing Lives in One Process

The backend runs as **N identical server-workers** (`SERVER_WORKERS`). A request may be answered by any of them, so nothing a second request depends on may live in the memory of the worker that served the first.

### Layers of `packages/core-backend/src`

```
contracts/        # interfaces and data only: what state services exist, the lock order
shared/           # small utilities with no state of their own
state-memory/     # the state contracts, for one process
state-postgres/   # the state contracts, shared through Postgres
modules/          # the domains; import contracts and shared, never an implementation
core/, tenancy/   # the server-worker's wiring: the one place implementations are chosen
supervisor/       # the parent process that starts the workers; node built-ins only
```

`state-memory` and `state-postgres` are siblings: neither imports the other, and a module imports neither. ESLint enforces these edges.

### What a module uses instead of its own memory

| Need | Contract (`contracts/state`) | Rule |
|------|------------------------------|------|
| Tell the other workers something changed | `ISignal` | Declare a topic beside the publisher. Every listener names its audience: `every-worker` (caches, browser streams) or `origin-worker` (work that must happen once) |
| Only one at a time | `IKeyedLock` | Lock kinds and their order are in `contracts/locks.ts`. A holder may only ask for a kind of a higher rank |
| A record a later request needs | `ISharedState` store or counter | Declared with a name and a lifetime |
| Work on a timer | `JobDeclaration` | Declared `once` (one worker runs it) or `every-worker`. No `setInterval` in a module |
| A copy kept for speed | a cache, dropped through an `InvalidationRelay` | `invalidate` drops here and tells the others; a worker that may have missed a message drops everything |
| A copy that cannot simply be dropped (settings, what a run came to, a session's focus) | `ISignal.follow` | The truth is a shared record or a table. Whoever changes it publishes a topic that carries no state, and each worker reads the truth again: on that topic, after a gap, and until the read succeeds. One read at a time. No module keeps a timer of its own to retry such a read |
| A value one worker applies to its graph and every worker must apply | `AppliedEverywhere` (`core/`, used by the wiring) | A numbered record plus a topic. The database orders the writes, so no clock is compared |

A signal can arrive late, twice, or after a newer one. So a signal says THAT something changed, never what it changed to, wherever the workers must end up agreeing. The exceptions carry something whose late or repeated arrival costs a redraw (an event for a browser's stream).

The state services have a database handle of their own (`core/worker-state.ts`), with a time limit on every statement and a few connections taken out of the worker's `DB_POOL_MAX`. That is the one place a database that stops answering is bounded for them. Three limits, each for a different wait:

- A statement on the state pool: `statementTimeoutMs` (five seconds), set on the handle.
- A statement on the session's one connection (listening, locks): its `timeoutMs`, given the same five seconds in the same place.
- Opening a connection, and a checkout that waits behind a saturated pool: the handle's connect limit (`connectionTimeoutMillis`, thirty seconds, as for every handle `createDb` makes). The statement limit does not cover these; no statement is running yet.

`core/__tests__/state-chokepoints.test.ts` reads the source for what can be read off it: every Postgres state service is built in `worker-state.ts`; the ones that use a pool (the shared store, the signal's sends, the lock's announcements) are given that handle's pool, and the session, which owns its one connection, is given the same limit there; no file in `state-postgres/` but the session's sets a statement limit; only the listed files listen for the gap themselves; only `worker-state.ts` calls the retry, and the modules that follow set no timer.

An **empty** `new Map()`, `Set`, `WeakMap` or `WeakSet` held in a class field or at module level, a `setInterval` and a lock made by hand are lint errors in `modules/` (`bevel/no-worker-local-state`). A collection built with its contents is a lookup table and passes. Where an empty one is right (a memo of something already on disk, a per-connection table), the disable comment says why it is safe on N workers.

The rule does not see a variable that a factory function keeps alive in its closure (`let failure` inside `createXRoutes`). Those are read by hand in review.

### Testing it

- The shared store, the counter and the keyed lock each have one suite (`src/__tests__/state-contract-suites.ts`) that both implementations pass. The signal, the jobs and the lease are tested per implementation (`state-memory/__tests__`, `state-postgres/__tests__`).
- Behaviour across workers at unit level: two services on one `MemorySignalHub`.
- The wiring: `core/__tests__/two-server-workers.pg.test.ts` builds two whole graphs on one Postgres.
- Real processes: `apps/server/src/__tests__/server-workers.pg.test.ts` runs the supervisor with three workers against Postgres.
- The two lint rules: `shared/__tests__/layers.lint.test.ts`.

## 6. Summary of Non-Negotiables

| Rule | Rationale |
|------|-----------|
| No state in one worker's memory that another request depends on | Any worker may answer; state goes through the state contracts |
| Organize by domain, not by layer | Keeps related logic cohesive and modules independently evolvable |
| Define interfaces before implementations | Decouples consumers from providers; enables substitution |
| Private fields + purpose-built accessors | Prevents callers from depending on internal data shapes |
| Inject all dependencies | Makes code testable, swappable, and explicit about what it needs |
| No cross-domain internal imports | Enforces module boundaries; domains communicate through contracts |
