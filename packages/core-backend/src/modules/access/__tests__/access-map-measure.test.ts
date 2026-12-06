import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  buildKbRepository,
  formatReport,
  generateKb,
  measureAccessMap,
  MeasureSetupError,
  type MeasureOptions,
} from './access-map-measure.js';

const execFileAsync = promisify(execFile);

/**
 * The access-map measurement at a few hundred files, so the command that
 * runs it at full size (`measure:access-map`) cannot rot. It asserts that
 * every figure is reported and that the knowledge base is the same on every
 * run; it holds no figure to a limit (timings on shared runners are noise).
 */
const SMALL: MeasureOptions = {
  seed: 7,
  files: 300,
  bulk: 100,
  accessFiles: 8,
  ownEntries: 12,
  unchangedCommits: 5,
  accessCommits: 2,
  rounds: 10,
};

describe('access-map measurement, at a small size', () => {
  it('reports every figure', async () => {
    const r = await measureAccessMap(SMALL);

    expect(r.files).toBe(300);
    expect(r.places).toEqual({ total: 1 + 1 + 8 + 12 + 1, rolesFile: 1, groupsFile: 1, accessFiles: 8, ownEntryFiles: 12, pluginFolders: 1 });
    // The seed lists every file version that declares something: the rules files and the pages with own entries.
    expect(r.seedDeclaring).toBeGreaterThanOrEqual(12);
    expect(r.seedRowBytes).toBeGreaterThan(0);
    expect(Number.isFinite(r.headMapBytes)).toBe(true);
    for (const t of [r.singleRead, r.batchRead, r.coldMap]) {
      expect(t.rounds).toBeGreaterThan(0);
      expect(t.medianMs).toBeGreaterThan(0);
      expect(t.p95Ms).toBeGreaterThanOrEqual(t.medianMs);
    }
    expect(r.batchRead.entries).toBe(100);
    expect(r.atRefUnchanged.commits).toBe(5);
    expect(r.atRefAccessChanged.commits).toBe(2);
    // Each commit that changes an access file has rules no other commit has: one model each.
    expect(r.atRefAccessChanged.modelsBuilt).toBe(2);
    expect(r.atRefUnchanged.modelsBuilt).toBeLessThanOrEqual(1);
    for (const phase of [r.atRefUnchanged, r.atRefAccessChanged]) expect(Number.isFinite(phase.heapGrowthBytes)).toBe(true);

    const text = formatReport(r);
    for (const label of ['R, places that declare access', 'head map in memory', 'stored seed row', 'single read check', 'batch check', 'first map built cold', 'no access change', 'one access change']) {
      expect(text).toContain(label);
    }
  });

  it('refuses to start without git, in a sentence that says so', async () => {
    const pathBefore = process.env.PATH;
    process.env.PATH = '';
    try {
      const refused = await measureAccessMap(SMALL).catch((err: unknown) => err);
      expect(refused).toBeInstanceOf(MeasureSetupError);
      expect((refused as Error).message).toMatch(/^git was not found on the PATH: .*needs git\.$/);
    } finally {
      process.env.PATH = pathBefore;
    }
  });

  it('refuses options it cannot honour, rather than capping them or crashing', () => {
    // Every pages-outside-the-bulk-folder count at SMALL, so ownEntries can take them all.
    const outside = SMALL.files - SMALL.bulk - (3 + 3 + SMALL.accessFiles - 1);
    const refused: Array<Partial<MeasureOptions>> = [
      { accessFiles: 1_002 }, // one more than the root plus one per folder
      { accessFiles: 0 },
      { ownEntries: outside + 1 },
      { ownEntries: outside + SMALL.bulk, bulk: 0 }, // every page declares: no plain page for the read checks
      { files: Number.POSITIVE_INFINITY },
      { unchangedCommits: Number.MAX_SAFE_INTEGER + 1 },
      { rounds: 0 },
      { rounds: 1.5 },
      { seed: 2 ** 32 },
    ];
    for (const change of refused) expect(() => generateKb({ ...SMALL, ...change }), JSON.stringify(change)).toThrow(MeasureSetupError);
    // At the limit the generator honours what it was asked, and reports it.
    expect(generateKb({ ...SMALL, ownEntries: outside }).places.ownEntryFiles).toBe(outside);
  });

  it('builds the same knowledge base on every run, and another one from another seed', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-access-measure-test-'));
    try {
      const a = await buildKbRepository(path.join(root, 'a'), SMALL);
      const b = await buildKbRepository(path.join(root, 'b'), SMALL);
      expect(b.headCommit).toBe(a.headCommit);
      expect(b.accessCommits).toEqual(a.accessCommits);
      expect(b.unchangedCommits).toEqual(a.unchangedCommits);
      expect(b.places).toEqual(a.places);
      const { stdout } = await execFileAsync('git', ['-C', a.repo, 'ls-files'], { encoding: 'utf-8' });
      expect(stdout.trim().split('\n')).toHaveLength(SMALL.files);

      expect(generateKb({ ...SMALL, seed: 8 }).files).not.toEqual(generateKb(SMALL).files);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
