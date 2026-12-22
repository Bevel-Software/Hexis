import { defineConfig } from 'vitest/config';
import path from 'node:path';
import fs from 'node:fs';
import dotenv from 'dotenv';

// Bounded upward walk from this config to find the monorepo `.env`. The
// real distance is fixed (`packages/core-backend/` → repo root, two hops),
// but the cap also doubles as a "we've climbed past anything reasonable"
// stop in case this file is ever copied somewhere unexpected.
const MAX_DIRECTORY_TRAVERSAL_DEPTH = 10;

// Look upward from this config for the monorepo `.env` and load it into
// `process.env` before vitest decides which files to include. This is what
// lets `*.live.test.ts` auto-enable when an API key is configured locally
// without the developer setting any extra env var. Pure JS — works the same
// on Windows, macOS, and Linux.
function loadMonorepoEnv(): void {
  let dir = __dirname;
  for (let i = 0; i < MAX_DIRECTORY_TRAVERSAL_DEPTH; i++) {
    const candidate = path.join(dir, '.env');
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate });
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}
loadMonorepoEnv();

// The suite's default branch, whatever the local `.env` says. Only the
// default branch is protected (D124): `current-company-state`, which fixtures
// still name, is an ordinary branch. Forced (not `||=`), and the retired
// PROTECTED_BRANCHES is taken out so a local `.env` cannot bring it back.
process.env.DEFAULT_BRANCH = 'target-company-state';
delete process.env.PROTECTED_BRANCHES;

// `*.live.test.ts` files hit real third-party APIs using credentials from
// the local `.env`. They run only when at least one supported API key is
// present — so CI (no secrets) skips them automatically, while a developer
// with a populated `.env` gets them for free as part of `pnpm test`. The
// `test:live` script (see `package.json`) targets just these files.
const LIVE_API_KEY_VARS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'] as const;
const liveTestsEnabled = LIVE_API_KEY_VARS.some((v) => !!process.env[v]);

/** The test files whose name ends in `<kind>test.ts`. */
const files = (kind: string): string => `src/**/__tests__/**/*.${kind}test.ts`;

export default defineConfig({
  resolve: {
    alias: {
      '@bevel-software/platform-shared': path.resolve(__dirname, '../shared/src'),
    },
  },
  test: {
    ...(process.env.HEXIS_TEST_REPORT_DIR ? {
      reporters: ['default', 'json'],
      outputFile: { json: process.env.HEXIS_TEST_REPORT_DIR + '/backend.json' },
    } : {}),
    setupFiles: ['./src/test-setup.ts'],
    // Three groups, told apart by the file's name, so that a red run says at
    // once what kind of thing broke. `test-groups.test.ts` holds a file to its
    // group. All of them run on every pull request; `pnpm test` is the first.
    projects: [
      {
        // One rule or one part, with no database, no git and no server: `*.test.ts`.
        extends: true,
        test: { name: 'unit', include: [files('')], exclude: ['**/node_modules/**', files('{git,pg,s3,server,live}.')] },
      },
      {
        // One part against the real thing: git (`*.git.test.ts`), Postgres (`*.pg.test.ts`), an S3 bucket (`*.s3.test.ts`), an API (`*.live.test.ts`).
        extends: true,
        test: { name: 'integration', include: [files('{git,pg,s3}.'), ...(liveTestsEnabled ? [files('live.')] : [])] },
      },
      {
        // A whole Hexis: HTTP, the agent tools, real git and Postgres. What only shows when the parts meet: `*.server.test.ts`.
        extends: true,
        test: { name: 'server', include: [files('server.')] },
      },
    ],
    environment: 'node',
    // The git-service suites run real `git clone`/`push`/`fetch` against local
    // bare remotes; on Windows (slower fs + Defender scanning the temp clones)
    // these comfortably exceed vitest's 5s default. Linux/CI never approaches
    // this ceiling, so it only buys headroom for slow dev machines. `hookTimeout`
    // covers the `afterEach` cleanups that retry `fs.rm` past transient EBUSY.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
