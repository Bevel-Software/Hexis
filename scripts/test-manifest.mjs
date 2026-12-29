// Retain case IDs and outcomes only. Do not publish absolute paths, logs or assertion data.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function manifest(report, root) {
  assert.equal(report.success, true, 'incomplete Vitest run');
  assert(report.testResults.length, 'empty report');
  return report.testResults.map(test => {
    const file = relative(root, test.name).replaceAll('\\', '/');
    assert(file.startsWith('src/') && test.status !== 'failed', file);
    const cases = test.assertionResults.map(({ fullName, status }) => {
      assert(fullName && ['passed', 'pending', 'skipped', 'todo'].includes(status), file + ': ' + status);
      return [fullName, status];
    }).sort();
    assert(cases.length, 'empty suite ' + file);
    if (file.endsWith('.pg.test.ts')) {
      assert(cases.some(([, status]) => status === 'passed'), 'skipped database suite ' + file);
    }
    return { file, cases };
  });
}

function checkInventory(inventory, shards) {
  const results = shards.flat();
  const names = results.map(row => row.file);
  assert.equal(new Set(names).size, names.length, 'duplicate test file');
  assert.deepEqual(names.sort(), [...inventory].sort(), 'file inventory mismatch');
  return results;
}

// The normal path cannot depend on a previous run of the same commit.
// MCP_PERF is an opt-in timing probe. All ordinary CI cases must run.
export function verifyExecution(inventory, shards, server) {
  const backend = checkInventory(inventory, shards);
  assert(server.some(row => row.file.endsWith('/server-workers.pg.test.ts')), 'missing server-workers database tests');
  for (const { file, cases } of [...backend, ...server]) {
    for (const [name, status] of cases) {
      if (status === 'passed') continue;
      assert(status === 'skipped' && file === 'src/modules/mcp/__tests__/mcp.e2e.test.ts' &&
        name === 'per-request overhead (reported, not asserted) measures tools/list and tools/call latency against a warm process',
      'unexpected skip or failure: ' + file + ' ' + name);
    }
  }
}

export function compare(inventory, reference, shards) {
  const ordered = files => [...files].sort((a, b) => a.file.localeCompare(b.file));
  const results = checkInventory(inventory, shards);
  assert.deepEqual(ordered(results), ordered(reference), 'test cases or statuses differ');
}

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const backend = 'packages/core-backend';
const server = 'apps/server';

// Run as a command; imported (by its tests), only the functions above.
// Usage: test-manifest.mjs <revision> collect <dir> <label>
//        test-manifest.mjs <revision> verify|compare <dir>
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const usage = 'usage: test-manifest.mjs <revision> collect <dir> <label> | test-manifest.mjs <revision> verify|compare <dir>';
  const revision = process.argv[2];
  const [mode, dir, label] = process.argv.slice(3);
  assert(mode === 'collect' || mode === 'verify' || mode === 'compare', usage);
  assert(revision && dir, usage);
  if (mode === 'compare' || mode === 'verify') {
    const load = name => {
      const row = read(resolve(dir, name, 'manifest.json'));
      assert.equal(row.revision, revision, 'wrong revision ' + name);
      assert.equal(row.label, name);
      return row;
    };
    const checks = load('checks');
    const shards = [load('first').backend, load('second').backend];
    verifyExecution(checks.inventory, shards, checks.server);
    if (mode === 'compare') {
      const baseline = load('reference');
      compare(checks.inventory, baseline.backend, shards);
      compare(checks.server.map(row => row.file), baseline.server, [checks.server]);
    }
    console.log('Verified backend and server outcomes for', revision);
  } else {
    assert.equal(mode, 'collect');
    const row = { revision, label };
    if (label !== 'checks') row.backend = manifest(read(resolve(dir, 'backend.json')), backend);
    if (label === 'reference' || label === 'checks') {
      row.server = manifest(read(resolve(dir, 'server.json')), server);
      assert(row.server.some(({ file }) => file.endsWith('/server-workers.pg.test.ts')));
      row.inventory = read(resolve(dir, 'inventory.json'))
        .map(({ file }) => relative(backend, file).replaceAll('\\', '/'));
      assert(row.inventory.some(file => file.endsWith('.pg.test.ts')));
      if (label === 'reference') compare(row.inventory, row.backend, [row.backend]);
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, 'manifest.json'), JSON.stringify(row));
  }
}
