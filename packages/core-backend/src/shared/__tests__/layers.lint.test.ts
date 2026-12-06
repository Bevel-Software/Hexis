import { describe, it, expect } from 'vitest';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

/**
 * The layers of the backend, and state in one server-worker's memory, are
 * linted.
 *
 * A deployment runs several identical server-workers. A module is correct
 * across them only if what it keeps beyond one request goes through a state
 * contract, and that rests on two rules of the repo's `eslint.config.js`:
 * what a folder may import (`no-restricted-imports`, the layers), and what a
 * module file may keep in memory (`bevel/no-worker-local-state`,
 * `eslint.worker-state.js`). CI lints only the files a change touches; this
 * suite runs both rules, from the repo's own config, over the shapes they
 * must and must not flag.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO_ROOT = resolve(SRC, '..', '..', '..');
const BE = 'packages/core-backend/src';
const IMPORTS = 'no-restricted-imports';
const STATE = 'bevel/no-worker-local-state';

let instance: ESLint | null = null;
function eslint(): ESLint {
  instance ??= new ESLint({ cwd: REPO_ROOT, ruleFilter: ({ ruleId }) => ruleId === IMPORTS || ruleId === STATE });
  return instance;
}

/** Lint `code` as the file at `path` (relative to the repo root); the messages of `rule`. */
async function lintAs(path: string, code: string, rule: string): Promise<string[]> {
  const [result] = await eslint().lintText(code, { filePath: join(REPO_ROOT, path) });
  return result.messages.filter((m) => m.ruleId === rule).map((m) => m.message);
}

const importing = (spec: string) => `import { x } from '${spec}';\nexport { x };\n`;
/** Every layer message says so; ESLint puts the import it is about in front. */
const layerHits = (messages: string[]) => messages.filter((m) => m.includes('Layers:'));

describe('lint: the layers of the backend', () => {
  /**
   * However the path is spelled. A rule that knows one spelling is a rule
   * that the next person works around without meaning to.
   */
  it.each([
    ['a direct climb', '../../state-postgres/index.js'],
    ['the wiring', '../../core/worker-state.js'],
    ['the folder itself, with nothing after it', '../../core'],
    ['a longer climb that comes back through src/', '../../../src/state-postgres/pg-signal.js'],
    ["the package's own name", '@bevel-software/platform-core-backend/supervisor'],
    ['the supervisor', '../../supervisor/index.js'],
    ['the tenancy wiring', '../../tenancy/static-tenant-source.js'],
    ['the in-process implementation', '../../state-memory/index.js'],
  ])('a domain module may not import an implementation or the wiring: %s', async (_how, spec) => {
    const messages = await lintAs(`${BE}/modules/mcp/__lint_fixture__.ts`, importing(spec), IMPORTS);
    expect(layerHits(messages), spec).toHaveLength(1);
    // The first lint of the suite pays for loading the config and the parser.
  }, 60_000);

  it('a domain module in a subfolder is held to the same, at its own depth', async () => {
    const at = `${BE}/modules/workspace/startup/__lint_fixture__.ts`;
    expect(layerHits(await lintAs(at, importing('../../../state-memory/index.js'), IMPORTS))).toHaveLength(1);
    // One level up from there is its own module, where a folder may carry any name.
    expect(layerHits(await lintAs(at, importing('../core/thing.js'), IMPORTS))).toEqual([]);
  });

  it('a domain module may import the contracts and the shared utilities', async () => {
    for (const spec of ['../../contracts/state/index.js', '../../contracts/locks.js', '../../shared/logging.js']) {
      expect(layerHits(await lintAs(`${BE}/modules/mcp/__lint_fixture__.ts`, importing(spec), IMPORTS)), spec).toEqual([]);
    }
  });

  it.each([
    ['contracts/', `${BE}/contracts/state/__lint_fixture__.ts`, '../../shared/logging.js'],
    ['contracts/', `${BE}/contracts/__lint_fixture__.ts`, '../modules/workspace/index.js'],
    ['shared/', `${BE}/shared/__lint_fixture__.ts`, '../modules/workspace/index.js'],
    ['shared/', `${BE}/shared/__lint_fixture__.ts`, '../state-memory/index.js'],
    ['shared/', `${BE}/shared/__lint_fixture__.ts`, '../core'],
    ['state-memory/', `${BE}/state-memory/__lint_fixture__.ts`, '../state-postgres/index.js'],
    ['state-memory/', `${BE}/state-memory/__lint_fixture__.ts`, '../modules/workspace/index.js'],
    ['state-postgres/', `${BE}/state-postgres/__lint_fixture__.ts`, '../state-memory/index.js'],
    ['state-postgres/', `${BE}/state-postgres/__lint_fixture__.ts`, '../core/worker-state.js'],
    // The tenancy wiring is part of the server-worker, as `core/` is: below it, nothing imports it.
    ['contracts/', `${BE}/contracts/__lint_fixture__.ts`, '../tenancy/static-tenant-source.js'],
    ['shared/', `${BE}/shared/__lint_fixture__.ts`, '../tenancy/static-tenant-source.js'],
    ['state-memory/', `${BE}/state-memory/__lint_fixture__.ts`, '../tenancy/static-tenant-source.js'],
    ['state-postgres/', `${BE}/state-postgres/__lint_fixture__.ts`, '../tenancy/static-tenant-source.js'],
    ['contracts/', `${BE}/contracts/__lint_fixture__.ts`, '../supervisor/index.js'],
    ['shared/', `${BE}/shared/__lint_fixture__.ts`, '../supervisor/index.js'],
  ])('%s may not import %s → %s', async (_layer, at, spec) => {
    expect(layerHits(await lintAs(at, importing(spec), IMPORTS)), `${at} → ${spec}`).toHaveLength(1);
  });

  it('the two implementations may import the contracts and the shared utilities', async () => {
    for (const at of [`${BE}/state-memory/__lint_fixture__.ts`, `${BE}/state-postgres/__lint_fixture__.ts`]) {
      for (const spec of ['../contracts/state/index.js', '../shared/in-process-keyed-lock.js']) {
        expect(layerHits(await lintAs(at, importing(spec), IMPORTS)), `${at} → ${spec}`).toEqual([]);
      }
    }
  });

  it("the supervisor may import Node's own modules and its own files, and nothing of the application", async () => {
    const at = `${BE}/supervisor/__lint_fixture__.ts`;
    expect(layerHits(await lintAs(at, importing('node:cluster'), IMPORTS))).toEqual([]);
    expect(layerHits(await lintAs(at, importing('./workers-env.js'), IMPORTS))).toEqual([]);
    for (const spec of ['../shared/logging.js', '../core/lifecycle.js', 'pino']) {
      expect(layerHits(await lintAs(at, importing(spec), IMPORTS)), spec).toHaveLength(1);
    }
  });
});

describe('lint: state in one server-worker’s memory', () => {
  const MODULE = `${BE}/modules/mcp/__lint_fixture__.ts`;
  const flagged = (code: string, at = MODULE) => lintAs(at, code, STATE);

  it.each([
    ['a class field holding an empty Map', 'export class A {\n  private readonly seen = new Map<string, number>();\n}\n'],
    ['a class field holding an empty Set', 'export class A {\n  private readonly seen = new Set<string>();\n}\n'],
    ['a class field holding an empty WeakMap', 'export class A {\n  private readonly seen = new WeakMap<object, number>();\n}\n'],
    ['a module-level empty Map', 'const seen = new Map<string, number>();\nexport const size = () => seen.size;\n'],
    ['a module-level empty WeakSet', 'const seen = new WeakSet<object>();\nexport const has = (o: object) => seen.has(o);\n'],
    ['setInterval', 'export function start() {\n  return setInterval(() => undefined, 1000);\n}\n'],
    [
      'a lock made by hand',
      "import { InProcessKeyedLock } from '../../shared/in-process-keyed-lock.js';\nexport const lock = new InProcessKeyedLock();\n",
    ],
  ])('flags %s in a domain module', async (_what, code) => {
    expect(await flagged(code)).toHaveLength(1);
  });

  it.each([
    ['a collection built with its contents: a lookup table', "const KINDS = new Set(['a', 'b']);\nexport const is = (k: string) => KINDS.has(k);\n"],
    ['a collection inside a function: a request’s own scratch space', 'export function count(xs: string[]) {\n  const seen = new Set<string>();\n  for (const x of xs) seen.add(x);\n  return seen.size;\n}\n'],
    ['a collection inside a method', 'export class A {\n  run() {\n    const seen = new Map<string, number>();\n    return seen.size;\n  }\n}\n'],
    ['setTimeout: once, not on a timer', 'export function later() {\n  return setTimeout(() => undefined, 1000);\n}\n'],
  ])('does not flag %s', async (_what, code) => {
    expect(await flagged(code)).toEqual([]);
  });

  it('is silenced by a disable comment, which is where the reason is written', async () => {
    const code =
      'export class A {\n' +
      "  // eslint-disable-next-line bevel/no-worker-local-state -- the response streams this worker holds\n" +
      '  private readonly streams = new Map<string, unknown>();\n' +
      '}\n';
    expect(await flagged(code)).toEqual([]);
  });

  it('applies to the domain modules, not to the wiring or to the implementations of the state contracts', async () => {
    const code = 'export class A {\n  private readonly seen = new Map<string, number>();\n}\n';
    for (const at of [`${BE}/core/__lint_fixture__.ts`, `${BE}/state-memory/__lint_fixture__.ts`, `${BE}/state-postgres/__lint_fixture__.ts`]) {
      expect(await flagged(code, at), at).toEqual([]);
    }
  });

  /**
   * What the rule does NOT see, so that nobody takes its silence for more
   * than it is: a variable kept alive by a closure. `let` or a collection
   * inside a factory function that returns handlers lives as long as they do
   * and is one worker's own all the same. Found by hand for this reason in
   * the setup routes; a factory's variables are a reviewer's to read.
   */
  it('does not see state a factory function keeps in its closure', async () => {
    const code =
      'export function createRoutes() {\n' +
      '  const sessions = new Map<string, unknown>();\n' +
      '  let failure: string | null = null;\n' +
      '  return { get: (id: string) => sessions.get(id), failure: () => failure };\n' +
      '}\n';
    expect(await flagged(code)).toEqual([]);
  });
});
