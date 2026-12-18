import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Three things about the state several server-workers share are true because
 * each is done in ONE place, and stop being true the day a second place does
 * it its own way. They are read off the source here, as
 * `erasure-slices-wired-once.test.ts` reads it: a test of behaviour can only
 * show that the places it knows of behave, and the rule is about the places
 * nobody has written yet.
 *
 *   1. What the state services take of the database is bounded where their
 *      handle is made, and nowhere else: one handle with a time limit on
 *      every statement and a cap on connections, and every Postgres state
 *      service built on it.
 *   2. Keeping up with the other workers after signals were missed, and
 *      trying again after a read that failed, is `ISignal.follow`, retried
 *      by one job. A module that listens for the gap itself may only DROP
 *      what it keeps; one that must READ follows.
 *   3. Nothing keeps a timer of its own to retry a read of shared state.
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Every shipped source file under `src`, as `[path relative to src, text]`, tests and test support left out. */
async function shipped(): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__' && entry.name !== 'node_modules') await walk(full);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) {
        out.push([path.relative(src, full).split(path.sep).join('/'), await fs.readFile(full, 'utf8')]);
      }
    }
  };
  await walk(src);
  return out;
}

const filesWith = (files: Array<[string, string]>, pattern: RegExp): string[] =>
  files.filter(([, text]) => pattern.test(text)).map(([file]) => file).sort();

describe('the state several server-workers share, at its chokepoints', () => {
  it('every Postgres state service is built in one place, on the one handle whose statements and connections are bounded', async () => {
    const files = await shipped();
    for (const service of ['PgSharedState', 'PgSignal', 'PgKeyedLock', 'PgStateSession']) {
      expect(filesWith(files, new RegExp(`new ${service}\\(`)), service).toEqual(['core/worker-state.ts']);
    }
    const workerState = files.find(([file]) => file === 'core/worker-state.ts')![1];
    // The handle: made once, with both bounds.
    const handles = workerState.match(/createDb\(/g) ?? [];
    expect(handles).toHaveLength(1);
    const made = workerState.slice(workerState.indexOf('createDb('));
    const options = made.slice(0, made.indexOf('});') + 3);
    expect(options).toMatch(/max: opts\.database\.max/);
    expect(options).toMatch(/statementTimeoutMs: statementMs/);
    // The connections are taken out of the worker's allowance, not added to
    // it: the composition root gives the main pool what is left.
    const root = files.find(([file]) => file === 'core/create-core-services.ts')![1];
    expect(root).toMatch(/max: Math\.max\(1, sizing\.dbPoolMax - statePoolMax\)/);
    expect(root).toMatch(/max: statePoolMax \}/);
    // And it is that handle's pool each service is given: none is handed another.
    expect(workerState).toMatch(/const pool = db\.\$client;/);
    expect(workerState).toMatch(/new PgSharedState\(pool\)/);
    expect(workerState).toMatch(/new PgSignal\(signal, session, pool,/);
    expect(workerState).toMatch(/notify: pool/);
    // Nothing in the state layer bounds a statement for itself: the pool's
    // statements are bounded by the handle, and the one connection that is
    // not the pool's (the session's own, for listening and for the locks) is
    // given its limit where IT is made, from the same number.
    const stateLayer = files.filter(([file]) => file.startsWith('state-postgres/'));
    expect(filesWith(stateLayer, /withinLoopTime|query_timeout|statement_timeout/)).toEqual([
      'state-postgres/pg-state-session.ts',
    ]);
    expect(workerState).toMatch(/new PgStateSession\(\{ connectionString: opts\.database\.url, timeoutMs: statementMs \}\)/);
  });

  it('only what DROPS its copy listens for the gap itself; everything that must read again follows', async () => {
    const files = await shipped();
    expect(filesWith(files, /\.onGap\(/)).toEqual([
      // Drops what one cache keeps of the stored secrets.
      'core/create-core-services.ts',
      // Drops the replay buffer, and tells the streams to refetch.
      'modules/version-control/event-bus.ts',
      // Names the sessions whose records `follow` then reads.
      'modules/version-control/events.routes.ts',
      // Drops a cache.
      'shared/invalidation-relay.ts',
      // `follow` itself.
      'state-memory/memory-signal.ts',
    ]);
    // The composition root's one listener is the drop, and nothing more.
    const root = files.find(([file]) => file === 'core/create-core-services.ts')![1];
    expect(root.match(/\.onGap\(/g)).toHaveLength(1);
    expect(root).toMatch(/state\.signal\.onGap\(\(\) => mcpService\.onSecretsChanged\(null\)\);/);
  });

  it('one job retries what is followed, and nothing else retries a read of shared state on a timer of its own', async () => {
    const files = await shipped();
    expect(filesWith(files, /\.retryFollowed\(\)/)).toEqual(['core/worker-state.ts']);
    expect(filesWith(files, /\.sayGapIfOwed\(\)/)).toEqual(['core/worker-state.ts']);
    // The modules that keep a copy of shared state, and the helper they
    // share: none sets a timer. (`core/applied-everywhere.ts` is gone since 2f50f8f85.)
    for (const file of [
      'modules/settings/deployment-settings.service.ts',
      'modules/workspace/startup/shared-startup-phase.ts',
    ]) {
      const text = files.find(([name]) => name === file)![1];
      expect(text, file).not.toMatch(/setTimeout\(|setInterval\(/);
      expect(text, file).toMatch(/\.follow\(/);
    }
  });
});
