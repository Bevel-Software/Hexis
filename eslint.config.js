import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import {
  moduleBoundaries,
  MODULE_BOUNDARY_EXCEPTIONS,
  MODULE_BOUNDARY_TEST_FILES,
} from './eslint.module-boundaries.js'
import { workerStatePlugin } from './eslint.worker-state.js'

// What each layer of the backend is told when it imports a layer it may not;
// the block that uses them, below, says what the layers are.
const LAYERS_DOC = 'See "the layers of the backend" in eslint.config.js and Architecture.md.'
const LAYER_MESSAGES = {
  module:
    'Layers: a domain module imports the contracts (contracts/) and the shared utilities, never an implementation ' +
    'of the state contracts, the server-worker\'s wiring or the supervisor. Take what you need as a constructor ' +
    `argument typed by its contract; the composition root hands in the implementation. ${LAYERS_DOC}`,
  contracts:
    'Layers: contracts/ holds interfaces and data only and imports nothing of the package, so that everything ' +
    `may depend on it. Move behaviour to the layer that implements the contract. ${LAYERS_DOC}`,
  shared:
    'Layers: shared/ holds utilities every layer may use, so it imports none of them: no implementation of the ' +
    `state contracts, no wiring, no supervisor. ${LAYERS_DOC}`,
  stateMemory:
    'Layers: state-memory/ implements the state contracts inside one process and imports the contracts and the ' +
    `shared utilities, nothing of the application and not the Postgres implementation. ${LAYERS_DOC}`,
  statePostgres:
    'Layers: state-postgres/ implements the state contracts across server-workers and imports the contracts, the ' +
    'shared utilities and the database driver. What it needs of the in-process implementation it is handed as a ' +
    `contract by the composition root. ${LAYERS_DOC}`,
  supervisor:
    'Layers: the supervisor is the parent process and must not be able to load the application: it imports ' +
    `Node's own modules and its own files, nothing else. ${LAYERS_DOC}`,
}

/**
 * An import, from a file of the backend, that reaches one of the layer
 * folders named in `forbidden` (`a|b|c`). ONE pattern for every layer rule, so
 * that a layer cannot be reached by spelling the path another way:
 *
 *   - a relative climb to the folder (`../core/x.js`);
 *   - a climb that goes up further and comes back through `src/`
 *     (`../../../src/core/x.js`);
 *   - the package's own name (`@bevel-software/platform-core-backend/supervisor`);
 *   - the folder itself with nothing after it (`../core`, its index).
 *
 * `climb` is the relative part: any number of `../` by default; a module
 * file passes the exact number that leads from it to `src/`, because fewer
 * would still be inside its own module (`../core/` from a module's subfolder
 * is that module's own folder of that name).
 */
const reachesLayer = (forbidden, climb = '(?:\\.\\./)+') =>
  `^(?:${climb}|(?:\\.\\./)+(?:[^/]+/)*src/|@bevel-software/platform-core-backend/(?:dist/|src/)?)(?:${forbidden})(?:/|$)`

// The process-wide live bindings a backend module must not import; see the
// block that uses them below.
const LIVE_BINDING_PATHS = [
  {
    name: '@bevel-software/platform-shared',
    importNames: [
      'DEFAULT_BRANCH',
      'PROTECTED_BRANCHES',
      'PROTECTED_BRANCH_DISPLAY_NAMES',
      'configureBranchModel',
      'currentBranchModel',
      'branchModelFromEnv',
      'KNOWLEDGE_BASE_DIR',
      'SKILLS_DIR',
      'PLUGINS_DIR',
      'AGENTS_FILE',
      'configureKbLayout',
      'currentKbLayout',
      'onKbLayoutApplied',
    ],
    message:
      'Process-wide live binding — the browser\'s copy. Read the knowledge base\'s value from the injected KbContext (shared/kb-context.ts) instead.',
  },
]

export default defineConfig([
  globalIgnores([
    '**/dist/**',
    '**/build/**',
    '**/node_modules/**',
    'packages/core-backend/migrations/**',
    'workspaces/**',
  ]),
  {
    files: ['packages/**/*.{ts,tsx,js,jsx,mjs,cjs}', 'apps/**/*.{ts,tsx,js,jsx,mjs,cjs}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    files: ['packages/core-frontend/**/*.{ts,tsx}', 'apps/web/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
  },
  {
    // The browser's own `confirm()` can be silenced by the browser: after a
    // few dialogs it offers to stop the page creating more, and from then on
    // every `confirm()` answers false without showing anything — the page
    // reads that as Cancel, and the action it guarded stops without a word.
    // The app asks through its own dialog instead (`useConfirm()`, from the
    // shared components). A local function that happens to be called
    // `confirm` (the file tree's, `useConfirm()`'s result) is not the global
    // and is not flagged. `alert()` stays allowed: it refuses nothing.
    // `pnpm test` runs this rule over core-frontend's and apps/web's source
    // (`shared/__tests__/no-builtin-confirm.test.ts`), so CI fails on a new use.
    files: ['packages/core-frontend/**/*.{ts,tsx}', 'apps/web/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'confirm',
          message: "The browser can silence its own confirm(); ask with useConfirm() from the shared components.",
        },
      ],
      'no-restricted-properties': [
        'error',
        ...['window', 'globalThis', 'self'].map((object) => ({
          object,
          property: 'confirm',
          message: "The browser can silence its own confirm(); ask with useConfirm() from the shared components.",
        })),
      ],
    },
  },
  {
    // The backend logs through one port (`shared/logging.ts`), so that a
    // deployment's shell decides where lines go and what shape they take. A
    // bare `console.*` in a module bypasses that decision; the sink itself is
    // the one file allowed to call it, and suites may still spy on it.
    //
    // A `*.cli.ts` entry is the exception with a reason: no deployment ever
    // EXECUTES it. It is a command someone runs by hand (`tsx src/…/x.cli.ts`),
    // and its stdout IS its output; routing that through the logging port would
    // hand a one-off diagnostic to whatever sink a shell happened to install.
    // It is still compiled into `dist` and still copied into the image, because
    // the package's tsconfig includes all of `src` — so what holds is "never on
    // a path the server runs", not "never shipped". That is the invariant the
    // rule is about: the logging port exists so a DEPLOYMENT decides where its
    // lines go, and a file the deployment never calls makes no such decision.
    files: ['packages/core-backend/src/**/*.ts'],
    ignores: [
      'packages/core-backend/src/**/__tests__/**',
      'packages/core-backend/src/shared/logging.ts',
      'packages/core-backend/src/**/*.cli.ts',
    ],
    rules: { 'no-console': 'error' },
  },
  {
    // The shared package's live bindings (`DEFAULT_BRANCH`, `PLUGINS_DIR`, …)
    // and the helpers that read them are the BROWSER'S copy of the branch
    // model and the knowledge-base layout: one process-wide value, right for
    // a page that shows one deployment. The backend serves a knowledge base
    // per composition and reads those facts from `KbContext`
    // (`packages/core-backend/src/shared/kb-context.ts`), injected into every
    // service that needs one — a server hosting several knowledge bases in one
    // process has no single value to put in a binding. This rule is what keeps
    // a backend module from reaching for the binding out of habit; the one
    // permitted site (the composition root's mirror for overlays) disables it
    // on its line and says why.
    files: ['packages/core-backend/src/**/*.ts', 'packages/mcp-core/src/**/*.ts'],
    ignores: ['packages/core-backend/src/**/__tests__/**', 'packages/core-backend/src/test-setup.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: LIVE_BINDING_PATHS,
        },
      ],
    },
  },
  // Module boundaries. The Module Map promises that a domain module under
  // `packages/core-backend/src/modules/` is reached through its `index.ts`
  // (its public surface and contract) and never through its internals, so a
  // change inside one module cannot silently break another; the core
  // frontend's `src/modules/` follows the same index convention. The rule
  // is "Modular Domain-Driven Design" in the engineering knowledge base.
  //
  // The lint is the first gate because the import half of that rule is
  // mechanical: a machine answers it in seconds, for every file at once,
  // where an architecture review answers it one file per round, an hour of
  // pipeline each (PR #437 went three rounds for this alone). With the
  // import side settled here, the review spends its time on what no linter
  // sees: a file filed in the wrong module, a dependency edge the Module
  // Map forbids.
  //
  // Imports inside one module, and of `shared/`, `core/`, `lib/` and
  // packages, are untouched, as long as a relative path is written in
  // normal form (the rule refuses `./a/../b` in any module file, since a
  // pattern cannot tell where such a path lands). A package naming its own
  // `modules/<x>/...` export is held to the boundary like `../x/...`. Tests
  // are untouched: they may reach into another module's internals for a
  // fixture. `import()` expressions are not seen
  // by `no-restricted-imports`. The files not yet held to the rule are
  // listed, each with its reason, in `eslint.module-boundaries.js`; that
  // list is the backlog and only ever shrinks.
  // `module-boundaries.lint.test.ts` (core-backend) runs the rule in
  // `pnpm test`.
  //
  // These blocks come after the live-binding block above and repeat its
  // `paths` for the backend: a later block's options for the same rule
  // replace an earlier block's, they do not merge.
  ...moduleBoundaries({
    root: import.meta.dirname,
    exceptions: MODULE_BOUNDARY_EXCEPTIONS,
    paths: { 'packages/core-backend': LIVE_BINDING_PATHS },
    // A domain module imports the contracts and the shared utilities, never
    // an implementation of the state contracts, the server-worker's wiring or
    // the supervisor (see the layers below). At folder depth d, d+2 `../`
    // lead from a module file to `src/`.
    layers: {
      'packages/core-backend': (depth) => [
        {
          regex: reachesLayer('state-memory|state-postgres|core|tenancy|supervisor', `(?:\\.\\./){${depth + 2}}`),
          message: LAYER_MESSAGES.module,
        },
      ],
    },
  }),
  // The layers of the backend. A deployment runs several identical
  // server-workers, and a module is correct across them only if everything it
  // keeps beyond one request goes through a state contract. The folders make
  // that a matter of what may import what:
  //
  //   contracts/        interfaces and data. Imports nothing of the package.
  //   shared/           utilities with no state of their own. Imports contracts.
  //                     (One file from before the layers still imports two
  //                     module TYPES, `pending-proposals.ts`; it is excused
  //                     below by name, and nothing new may join it.)
  //   state-memory/     the state contracts inside one process.
  //   state-postgres/   the state contracts across server-workers.
  //   modules/          the domains. Import contracts and shared (above).
  //   core/, tenancy/   the server-worker: the one place that names an
  //                     implementation and hands it to the modules.
  //   supervisor/       the parent process. Imports nothing of the package.
  //
  // The two implementations are siblings: neither imports the other, each is
  // handed what it needs of the other as a contract. So a module cannot reach
  // a database lock, an implementation cannot reach a module, and the parent
  // process cannot load the application. Tests are untouched: a suite builds
  // its fixture from whichever implementation it needs.
  ...[
    ['contracts', 'modules|core|tenancy|shared|state-memory|state-postgres|supervisor', LAYER_MESSAGES.contracts],
    ['shared', 'modules|core|tenancy|state-memory|state-postgres|supervisor', LAYER_MESSAGES.shared, ['packages/core-backend/src/shared/pending-proposals.ts']],
    ['state-memory', 'modules|core|tenancy|state-postgres|supervisor', LAYER_MESSAGES.stateMemory],
    ['state-postgres', 'modules|core|tenancy|state-memory|supervisor', LAYER_MESSAGES.statePostgres],
  ].map(([folder, forbidden, message, excused = []]) => ({
    name: `layers/core-backend/${folder}`,
    files: [`packages/core-backend/src/${folder}/**/*.ts`],
    ignores: [...MODULE_BOUNDARY_TEST_FILES, ...excused],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: LIVE_BINDING_PATHS,
          patterns: [{ regex: reachesLayer(forbidden), message }],
        },
      ],
    },
  })),
  {
    name: 'layers/core-backend/supervisor',
    files: ['packages/core-backend/src/supervisor/**/*.ts'],
    ignores: MODULE_BOUNDARY_TEST_FILES,
    rules: {
      'no-restricted-imports': [
        'error',
        // Node's own modules and the supervisor's own files, and nothing else.
        // "Its own files" is `./`: the supervisor is one flat folder, and is
        // meant to stay small enough to be one. A file in a subfolder of it
        // could not import its parent under this pattern; give it its own
        // rule then, rather than widen this one to `../`.
        { patterns: [{ regex: '^(?!node:|\\./)', message: LAYER_MESSAGES.supervisor }] },
      ],
    },
  },
  {
    // State kept in one server-worker's memory, where the other workers
    // cannot see it, and work on a timer, which runs once per worker. The
    // rule's own file says what it flags and why (`eslint.worker-state.js`);
    // it applies to the domain modules, which is where a request's state must
    // not live. The server-worker's wiring (`core/`) and the implementations
    // of the state contracts are where such state is meant to be.
    //
    // CI lints the files a change touches and holds each to no more problems
    // than it had (`scripts/lint-ratchet.mjs`), so a file that predates the
    // rule keeps what it has until it is worked on, and a new file starts
    // clean. What stays in a worker on purpose carries a disable comment with
    // the reason, which is the register of exceptions.
    name: 'worker-local-state/core-backend',
    files: ['packages/core-backend/src/modules/**/*.ts'],
    ignores: MODULE_BOUNDARY_TEST_FILES,
    plugins: { bevel: workerStatePlugin },
    rules: { 'bevel/no-worker-local-state': 'error' },
  },
  {
    // The same plugin, registered with the rule OFF, wherever a disable
    // comment may name it: a comment naming a rule ESLint has not loaded is
    // itself an error.
    name: 'worker-local-state/known-elsewhere',
    files: ['packages/**/*.{ts,tsx}', 'apps/**/*.{ts,tsx}'],
    ignores: ['packages/core-backend/src/modules/**/*.ts'],
    plugins: { bevel: workerStatePlugin },
  },
  {
    // Operator scripts, run by hand with `node`, not bundled and not typed.
    // CommonJS is what `node scripts/x.cjs` wants, so the rule that forbids
    // `require()` in app source is measuring the wrong thing here.
    files: ['packages/*/scripts/**/*.cjs', 'scripts/**/*.{js,mjs,cjs}'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
])
