import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, manifest } from '../test-manifest.mjs';

const file = (name, status = 'passed') => ({
  name: '/repo/src/' + name,
  status: 'passed',
  assertionResults: [{ fullName: 'checks output', status }],
});
const files = [file('foo.test.ts'), file('store.pg.test.ts')];
const report = (...testResults) => manifest({ success: true, testResults }, '/repo');
const reference = report(...files);
const inventory = ['src/foo.test.ts', 'src/store.pg.test.ts'];
test('checks actual outcomes, including skips, independently of reporter order', () => {
  compare(inventory, reference, [report(files[1]), report(files[0])]);
  assert.throws(() => compare(inventory, reference, [report(files[0])]), /inventory/);
  assert.throws(() => compare(inventory, reference, [reference, report(files[1])]), /duplicate/);
  assert.throws(() => compare(inventory, reference, [report(file('foo.test.ts', 'pending')), report(files[1])]), /cases/);
  assert.throws(() => report(file('store.pg.test.ts', 'pending')), /database/);
  assert.throws(() => report(file('foo.test.ts', 'failed')), /failed/);
  assert.throws(() => report(file('foo.test.ts', 'cancelled')), /cancelled/);
  assert.throws(() => manifest({ success: false, testResults: files }, '/repo'), /incomplete/);
  assert.throws(() => report(), /empty/);
});

test('normal validation rejects missing files, duplicate files and unexpected skips without a reference build', async () => {
  const { verifyExecution } = await import('../test-manifest.mjs');
  const server = report(file('server-workers.pg.test.ts'));
  verifyExecution(inventory, [report(files[0]), report(files[1])], server);
  assert.throws(() => verifyExecution(inventory, [report(files[0])], server), /inventory/);
  assert.throws(() => verifyExecution(inventory, [reference, reference], server), /duplicate/);
  assert.throws(() => verifyExecution(inventory, [reference], report(files[0])), /server-workers/);
  assert.throws(() => verifyExecution(inventory, [report(file('foo.test.ts', 'skipped'), files[1])], server), /skip/);
  const optional = file('modules/mcp/__tests__/mcp.e2e.test.ts', 'skipped');
  optional.assertionResults[0].fullName = 'per-request overhead (reported, not asserted) measures tools/list and tools/call latency against a warm process';
  verifyExecution([...inventory, 'src/modules/mcp/__tests__/mcp.e2e.test.ts'], [reference, report(optional)], server);
  optional.assertionResults[0].fullName = 'a different case';
  assert.throws(() => verifyExecution([...inventory, 'src/modules/mcp/__tests__/mcp.e2e.test.ts'],
    [reference, report(optional)], server), /skip/);
});

test('normalizes the separators a report path may carry', () => {
  const mixed = { name: '/repo/src\\foo.test.ts', status: 'passed',
    assertionResults: [{ fullName: 'checks output', status: 'passed' }] };
  assert.deepEqual(report(mixed).map(({ file }) => file), ['src/foo.test.ts']);
});

test('collect reads its reports from the directory it is given', () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-manifest-'));
  try {
    const name = resolve(import.meta.dirname, '../../packages/core-backend/src/foo.test.ts');
    const report = { success: true, testResults: [{ name, status: 'passed',
      assertionResults: [{ fullName: 'checks output', status: 'passed' }] }] };
    writeFileSync(join(dir, 'backend.json'), JSON.stringify(report));
    const script = fileURLToPath(new URL('../test-manifest.mjs', import.meta.url));
    const run = spawnSync(process.execPath, [script, '0', 'collect', dir, 'first'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const row = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(row.label, 'first');
    assert.deepEqual(row.backend.map(({ file }) => file), ['src/foo.test.ts']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
