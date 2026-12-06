import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { realDisk } from '../../../__tests__/real-disk.js';
import type { IGitRunner } from '../../../shared/git.contract.js';
import { accessSourceOf } from '../../access-model/index.js';
import { NodeGitRunner } from '../../version-control/index.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { AccessControlService, type AccessModel } from '../access-control.service.js';
import { HEAD_MAP_LIMITS, HeadMaps, type HeadSeed, type IHeadSeedStore } from '../head-access-map.js';
import { TreeIndexer } from '../tree-index.js';

/**
 * The measurement of the access service on a large knowledge base: a seeded
 * generator of a synthetic knowledge base as a git repository, and a run of
 * the access service over it through its public gates, which reports what
 * the head maps and the gates at a ref cost.
 *
 * The full size is started by hand (`pnpm --filter
 * @bevel-software/platform-core-backend measure:access-map`, see
 * `access-map-measure.cli.ts`); the suite runs it at a few hundred files
 * (`access-map-measure.test.ts`) so it cannot rot. Every name it writes is
 * synthetic.
 */

const execFileAsync = promisify(execFile);
const KB = 'knowledge-base';
const WORKSPACE = 'ws';
/** Fixed author, committer and dates: the same options give the same commit ids. */
const IDENTITY = 'Synthetic Author <author@example.test> 1700000000 +0000';
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Synthetic Author',
  GIT_AUTHOR_EMAIL: 'author@example.test',
  GIT_AUTHOR_DATE: '1700000000 +0000',
  GIT_COMMITTER_NAME: 'Synthetic Author',
  GIT_COMMITTER_EMAIL: 'author@example.test',
  GIT_COMMITTER_DATE: '1700000000 +0000',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: os.devNull,
};

export interface MeasureOptions {
  /** PRNG seed: the same seed and sizes build the same knowledge base. */
  readonly seed: number;
  /** Files in the knowledge base, every one counted (rules files included). */
  readonly files: number;
  /** Entries of the one folder the batch check is asked over. */
  readonly bulk: number;
  /** `access.md` files outside the plugin folder, the root's included (the plugin folder has one more). */
  readonly accessFiles: number;
  /** Pages that declare access of their own in their frontmatter. */
  readonly ownEntries: number;
  /** Commits that change no access file, each asked once through a gate at a ref. */
  readonly unchangedCommits: number;
  /** Commits that change one `access.md`, each asked once through a gate at a ref. */
  readonly accessCommits: number;
  /** Rounds of the single read check (the batch check runs a tenth of them, the cold map three). */
  readonly rounds: number;
}

export const FULL_SIZE: MeasureOptions = {
  seed: 20261206,
  files: 20_000,
  bulk: 1_000,
  accessFiles: 250,
  ownEntries: 500,
  unchangedCommits: 100,
  accessCommits: 10,
  rounds: 200,
};

/**
 * The places that declare access, by kind, counted from the files written;
 * `total` is R. Every `access.md` counts, the plugin folder's included, and
 * the plugin folder adds its manifest.
 */
export interface DeclaringPlaces {
  readonly total: number;
  readonly rolesFile: number;
  readonly groupsFile: number;
  readonly accessFiles: number;
  readonly ownEntryFiles: number;
  readonly pluginManifests: number;
}

export interface Timing {
  readonly rounds: number;
  readonly medianMs: number;
  readonly p95Ms: number;
}

export interface AtRefPhase {
  readonly commits: number;
  /** Access models the gates built: each build reads the roles file at its commit. */
  readonly modelsBuilt: number;
  readonly heapGrowthBytes: number;
  readonly totalMs: number;
}

export interface MeasureReport {
  readonly options: MeasureOptions;
  readonly files: number;
  readonly headCommit: string;
  readonly places: DeclaringPlaces;
  readonly generateMs: number;
  /** Heap retained by the first head map (its model, tree and what each file version declares). */
  readonly headMapBytes: number;
  /** The seed the head maps hand their store, as the JSON the row keeps. */
  readonly seedRowBytes: number;
  readonly seedDeclaring: number;
  readonly singleRead: Timing;
  readonly batchRead: Timing & { readonly entries: number };
  /** A fresh service's first read, which waits for the head map built from nothing. */
  readonly coldMap: Timing;
  readonly atRefUnchanged: AtRefPhase;
  readonly atRefAccessChanged: AtRefPhase;
  /** Whether the heap figures were taken after a forced collection (`node --expose-gc`). */
  readonly gcForced: boolean;
  readonly machine: { readonly node: string; readonly platform: string; readonly cpu: string; readonly cpus: number };
}

/** Raised when the run cannot start; its message is the sentence to print. */
export class MeasureSetupError extends Error {}

// ── The generator ──────────────────────────────────────────────────────────

/** mulberry32: small, seeded and the same on every platform. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  'alpha', 'beacon', 'cobalt', 'delta', 'ember', 'fjord', 'granite', 'harbor', 'island', 'juniper',
  'kestrel', 'lantern', 'meadow', 'nimbus', 'orchard', 'pebble', 'quartz', 'river', 'summit', 'timber',
  'umber', 'valley', 'willow', 'xenon', 'yonder', 'zephyr',
];
const ROLES = ['Admin', 'Member', 'Viewer', 'Contractor'] as const;
const pad = (n: number, w: number) => String(n).padStart(w, '0');
const user = (n: number) => `user-${pad(n, 4)}@example.test`;
const USERS = 300;
const PLUGINS = 'Plugins';
const GROUPS = 20;

/** Which role a synthetic user holds. */
function roleOf(n: number): (typeof ROLES)[number] {
  if (n < 2) return 'Admin';
  if (n < 150) return 'Member';
  if (n < 250) return 'Viewer';
  return 'Contractor';
}

/** A member of Member, the reader the read checks are asked for. */
export const READER = user(10);

export interface GeneratedKb {
  readonly files: Map<string, string>;
  readonly places: DeclaringPlaces;
  /** Pages that declare nothing, which the read checks and the unchanged commits use. */
  readonly plainPages: string[];
  /** The `access.md` files below the root, which the access commits change. */
  readonly nestedAccessFiles: string[];
  readonly bulkFolder: string;
}

/** The knowledge base the options describe, as path → content. Pure: the same options, the same files. */
export function generateKb(opts: MeasureOptions): GeneratedKb {
  // Every option is checked here, where every run passes: a value the
  // generator cannot honour is refused, never silently capped, so a report
  // always measured the options it names.
  for (const [name, value] of Object.entries(opts)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new MeasureSetupError(`${name} takes a whole number from 0 to ${Number.MAX_SAFE_INTEGER}, not ${value}.`);
  }
  if (opts.seed > 0xffffffff) throw new MeasureSetupError(`seed takes at most ${0xffffffff}: a larger one builds the same knowledge base as a smaller one.`);
  if (opts.rounds < 1) throw new MeasureSetupError('rounds takes at least 1.');
  if (opts.accessFiles < 1) throw new MeasureSetupError("accessFiles takes at least 1: the root's access.md is one of them.");
  const rand = prng(opts.seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const sentence = (n: number) => Array.from({ length: n }, () => pick(WORDS)).join(' ');

  const files = new Map<string, string>();
  const roles = ROLES.map((r) => {
    const members = Array.from({ length: USERS }, (_, i) => i).filter((i) => roleOf(i) === r);
    return `  ${r}:\n${members.map((i) => `    - ${user(i)}\n`).join('')}`;
  });
  files.set('roles.yaml', `roles:\n${roles.join('')}`);
  const groupNames = Array.from({ length: GROUPS }, (_, g) => `Group-${pad(g + 1, 2)}`);
  files.set(
    'groups.yaml',
    `groups:\n${groupNames
      .map((g) => `  ${g}:\n${Array.from({ length: 10 }, () => `    - ${user(Math.floor(rand() * USERS))}\n`).join('')}`)
      .join('')}`,
  );
  files.set('access.md', '---\nread:\n  - everyone\nwrite:\n  - Admin\n  - Member\n---\n# Knowledge base\n');

  // One plugin folder: its manifest, its rules and one skill.
  const plugin = `${PLUGINS}/Plugin-Alpha`;
  files.set(`${plugin}/plugin.json`, '{ "name": "Plugin-Alpha" }\n');
  files.set(`${plugin}/access.md`, '---\nread:\n  - Member\n  - deny Contractor\n---\n');
  files.set(`${plugin}/skills/skill-01/SKILL.md`, `# skill\n${sentence(12)}\n`);

  // The folders pages land in: areas, topics and sub-topics, and the bulk folder.
  const folders: string[] = [];
  for (let a = 1; a <= 20; a++) {
    for (let t = 1; t <= 10; t++) {
      for (let s = 1; s <= 5; s++) folders.push(`Area-${pad(a, 2)}/Topic-${pad(t, 2)}/Sub-${pad(s, 2)}`);
    }
  }
  const bulkFolder = 'Area-00/Bulk';

  // Nested rules, each in a distinct folder (the root's is one of `accessFiles`).
  const nested = opts.accessFiles - 1;
  if (nested > folders.length) {
    throw new MeasureSetupError(`accessFiles takes at most ${folders.length + 1}: the root's and one in each of ${folders.length} folders.`);
  }
  if (opts.accessCommits > 0 && nested === 0) {
    throw new MeasureSetupError('access commits need at least one nested access.md (accessFiles of 2 or more).');
  }
  const ruled = new Set<string>();
  while (ruled.size < nested) ruled.add(pick(folders));
  const nestedAccessFiles = [...ruled].sort().map((f) => `${f}/access.md`);
  for (const file of nestedAccessFiles) files.set(file, accessMd(rand, groupNames, 0));

  const pages = opts.files - files.size;
  if (pages < opts.bulk) throw new MeasureSetupError(`${opts.files} files leave no room for a bulk folder of ${opts.bulk}.`);
  const pagePaths: string[] = [];
  for (let i = 0; i < opts.bulk; i++) pagePaths.push(`${bulkFolder}/Entry-${pad(i + 1, 5)}.md`);
  for (let i = opts.bulk; i < pages; i++) pagePaths.push(`${pick(folders)}/Page-${pad(i + 1, 6)}.md`);

  // Pages with entries of their own, chosen outside the bulk folder when there is room.
  const ownCandidates = pagePaths.length > opts.bulk ? pagePaths.slice(opts.bulk) : pagePaths;
  const own = new Set<string>();
  if (opts.ownEntries > ownCandidates.length) {
    throw new MeasureSetupError(`ownEntries takes at most ${ownCandidates.length}: the pages outside the bulk folder.`);
  }
  while (own.size < opts.ownEntries) own.add(pick(ownCandidates));
  const plainPages: string[] = [];
  for (const p of pagePaths) {
    const body = `# ${sentence(3)}\n\n${sentence(20 + Math.floor(rand() * 60))}\n`;
    if (own.has(p)) {
      files.set(p, `---\nread:\n  - deny everyone\n  - ${pick(['Admin', 'Member', 'Viewer'])}\n  - ${pick(groupNames)}\n---\n${body}`);
    } else {
      files.set(p, body);
      plainPages.push(p);
    }
  }
  // The read checks and the unchanged commits are asked of plain pages.
  if (plainPages.length === 0) throw new MeasureSetupError('these options leave no page that declares nothing, which the read checks are asked of.');

  // R is counted from the files written, by the platform's own rule for what
  // declares access, so it cannot disagree with the knowledge base it names.
  const sources = [...files.keys()].map((p) => accessSourceOf(p, PLUGINS));
  const count = (kind: ReturnType<typeof accessSourceOf>) => sources.filter((s) => s === kind).length;
  const places: DeclaringPlaces = {
    rolesFile: files.has('roles.yaml') ? 1 : 0,
    groupsFile: files.has('groups.yaml') ? 1 : 0,
    accessFiles: count('rules'),
    ownEntryFiles: own.size,
    pluginManifests: count('manifest'),
    total: count('fixed-name') + count('rules') + count('manifest') + own.size,
  };
  return { files, places, plainPages, nestedAccessFiles, bulkFolder };
}

/** A folder's rules; `revision` adds writers, so each access commit changes the file. */
function accessMd(rand: () => number, groups: readonly string[], revision: number): string {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const extra = Array.from({ length: revision }, (_, i) => `  - ${user(100 + i)}\n`).join('');
  return (
    `---\nread:\n  - ${pick(['Member', 'Viewer'])}\n  - ${pick(groups)}\n  - deny ${pick(['Contractor', 'Viewer'])}\n` +
    `write:\n  - Member\n${extra}---\n`
  );
}

async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const run = execFileAsync('git', args, { cwd, encoding: 'utf-8', env: { ...process.env, ...GIT_ENV }, maxBuffer: 64 * 1024 * 1024 });
  if (input !== undefined) run.child.stdin?.end(input);
  return (await run).stdout.trim();
}

/** Refuse to start without git, in a sentence. */
export async function requireGit(): Promise<void> {
  try {
    await execFileAsync('git', ['--version']);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new MeasureSetupError(
      code === 'ENOENT'
        ? 'git was not found on the PATH: the measurement builds a git repository and runs the access service over it, so it needs git.'
        : `git could not be run (${code ?? 'unknown error'}): the measurement needs a working git.`,
    );
  }
}

interface BuiltKb extends GeneratedKb {
  readonly repo: string;
  readonly headCommit: string;
  readonly unchangedCommits: Array<{ commit: string; path: string }>;
  readonly accessCommits: Array<{ commit: string; path: string }>;
}

/**
 * Write the knowledge base into `repo` as one commit on `main`, then the
 * history the gates at a ref are asked at, on `history` (the checkout stays
 * on the first commit): `unchangedCommits` that each change one plain page,
 * then `accessCommits` that each change one nested `access.md`.
 */
export async function buildKbRepository(repo: string, opts: MeasureOptions): Promise<BuiltKb> {
  const kb = generateKb(opts);
  await fs.mkdir(repo, { recursive: true });
  const dirs = new Set<string>();
  for (const p of kb.files.keys()) dirs.add(path.dirname(path.join(repo, p)));
  for (const d of dirs) await fs.mkdir(d, { recursive: true });
  for (const [p, text] of kb.files) await fs.writeFile(path.join(repo, p), text);
  await git(repo, ['init', '-q', '-b', 'main']);
  await git(repo, ['config', 'core.autocrlf', 'false']);
  await git(repo, ['add', '-A']);
  await git(repo, ['commit', '-qm', 'Synthetic knowledge base']);
  const headCommit = await git(repo, ['rev-parse', 'HEAD']);

  // The history, in one fast-import: nothing in the checkout or its index moves.
  const rand = prng(opts.seed ^ 0x5eed);
  const groups = Array.from({ length: GROUPS }, (_, g) => `Group-${pad(g + 1, 2)}`);
  const changes: Array<{ path: string; text: string; access: boolean }> = [];
  for (let i = 0; i < opts.unchangedCommits; i++) {
    const p = kb.plainPages[Math.floor(rand() * kb.plainPages.length)]!;
    changes.push({ path: p, text: `${kb.files.get(p)}\nRevision ${i + 1}.\n`, access: false });
  }
  for (let i = 0; i < opts.accessCommits; i++) {
    const p = kb.nestedAccessFiles[Math.floor(rand() * kb.nestedAccessFiles.length)]!;
    changes.push({ path: p, text: accessMd(rand, groups, i + 1), access: true });
  }
  const stream: string[] = [];
  const data = (s: string) => `data ${Buffer.byteLength(s)}\n${s}\n`;
  changes.forEach((c, i) => {
    stream.push(`commit refs/heads/history\nmark :${i + 1}\ncommitter ${IDENTITY}\n${data(`Change ${c.path}`)}`);
    if (i === 0) stream.push(`from ${headCommit}\n`);
    stream.push(`M 100644 inline ${c.path}\n${data(c.text)}`);
  });
  const marks = path.join(repo, '.git', 'synthetic-marks');
  if (changes.length > 0) await git(repo, ['fast-import', '--quiet', `--export-marks=${marks}`], stream.join(''));
  const byMark = new Map<number, string>();
  if (changes.length > 0) {
    for (const line of (await fs.readFile(marks, 'utf-8')).split('\n').filter(Boolean)) {
      const [mark, sha] = line.split(' ');
      byMark.set(Number(mark!.slice(1)), sha!);
    }
  }
  const asked = changes.map((c, i) => {
    const commit = byMark.get(i + 1);
    if (!commit) throw new MeasureSetupError(`fast-import did not report commit ${i + 1}.`);
    return { commit, path: c.path, access: c.access };
  });
  return {
    ...kb,
    repo,
    headCommit,
    unchangedCommits: asked.filter((a) => !a.access),
    accessCommits: asked.filter((a) => a.access),
  };
}

// ── The run ────────────────────────────────────────────────────────────────

/** What the service asked git, as far as the counts need: the access-model builds. */
class CountingGit {
  modelBuilds = 0;
  readonly runner: IGitRunner;
  constructor() {
    const real = new NodeGitRunner();
    this.runner = {
      defaultTimeoutMs: real.defaultTimeoutMs,
      credentials: real.credentials,
      run: ((cwd: string, args: string[], runOpts?: unknown) => {
        // A model build reads the roles file at its commit (`<commit>:roles.yaml`)
        // in its one batch; nothing else the gates do asks for it by that name.
        if (args[0] === 'cat-file') {
          const input = String((runOpts as { input?: unknown } | undefined)?.input ?? '');
          if (/^[0-9a-f]+:roles\.yaml$/m.test(input)) this.modelBuilds++;
        }
        return (real.run as (...a: unknown[]) => unknown)(cwd, args, runOpts);
      }) as IGitRunner['run'],
    };
  }
}

/** The seed store double: keeps the last seed it was handed, as the row would. */
class RecordingSeedStore implements IHeadSeedStore {
  saved: HeadSeed | null = null;
  async load(): Promise<HeadSeed | null> {
    return null;
  }
  async save(seed: HeadSeed): Promise<void> {
    this.saved = seed;
  }
}

/**
 * The service as the composition root wires it, over the workspace `ws`
 * under `root`, with the deployment's head-map limits but one: the first
 * read waits for the head map however many bytes it reads, so a cold read
 * times the map's build.
 */
function service(root: string, git: CountingGit, store?: IHeadSeedStore): AccessControlService {
  const workspaces = {
    getWorkspacePath: async (id: string) => path.join(root, id),
    ensureRemotesFetched: async () => undefined,
  } as unknown as WorkspaceService;
  const limits = { ...HEAD_MAP_LIMITS, waitBytes: Number.POSITIVE_INFINITY };
  const headMaps = new HeadMaps<AccessModel>(git.runner, new TreeIndexer(), limits, store);
  return new AccessControlService(workspaces, KB, realDisk(), [], git.runner, undefined, {}, undefined, undefined, headMaps);
}

const gc = (globalThis as { gc?: () => void }).gc;
function heapUsed(): number {
  if (gc) {
    gc();
    gc();
  }
  return process.memoryUsage().heapUsed;
}

function timing(samples: number[]): Timing {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return { rounds: samples.length, medianMs: round(at(0.5)), p95Ms: round(at(0.95)) };
}
const round = (ms: number) => Math.round(ms * 1000) / 1000;

async function timed(fn: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}

/** Wait, a bounded time, for the head maps to hand their store a seed (they do it without being awaited). */
async function seedSaved(store: RecordingSeedStore): Promise<HeadSeed> {
  for (let i = 0; i < 200 && !store.saved; i++) await new Promise((r) => setTimeout(r, 10));
  if (!store.saved) throw new Error('no head map was built: the first read was answered from the checkout');
  return store.saved;
}

/** Build the knowledge base in a temporary folder, measure, and remove the folder. */
export async function measureAccessMap(opts: MeasureOptions): Promise<MeasureReport> {
  await requireGit();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-access-measure-'));
  try {
    const repo = path.join(root, WORKSPACE, KB);
    const generateStart = performance.now();
    const kb = await buildKbRepository(repo, opts);
    const generateMs = round(performance.now() - generateStart);
    const rand = prng(opts.seed ^ 0xc0ffee);
    const plainPage = () => kb.plainPages[Math.floor(rand() * kb.plainPages.length)]!;

    // A first map built cold, in fresh services; the first also gives the map's size and its seed.
    const git = new CountingGit();
    const store = new RecordingSeedStore();
    const svc = service(root, git, store);
    const before = heapUsed();
    const cold = [await timed(() => svc.canRead(WORKSPACE, READER, plainPage()))];
    const seed = await seedSaved(store);
    const headMapBytes = heapUsed() - before;
    for (let i = 1; i < 3; i++) {
      const fresh = new RecordingSeedStore();
      const other = service(root, new CountingGit(), fresh);
      cold.push(await timed(() => other.canRead(WORKSPACE, READER, plainPage())));
      await seedSaved(fresh);
    }

    // Warm checks, answered from the map the first service holds.
    const single: number[] = [];
    for (let i = 0; i < opts.rounds; i++) single.push(await timed(() => svc.canRead(WORKSPACE, READER, plainPage())));
    const bulkPaths = Array.from({ length: opts.bulk }, (_, i) => `${kb.bulkFolder}/Entry-${pad(i + 1, 5)}.md`);
    const batch: number[] = [];
    for (let i = 0; i < Math.max(3, Math.floor(opts.rounds / 10)); i++) {
      batch.push(
        await timed(async () => {
          const answers = await svc.canReadBatch(WORKSPACE, READER, bulkPaths);
          if (answers.size !== bulkPaths.length) throw new Error('the batch check answered fewer entries than it was asked');
        }),
      );
    }

    // Gates at a ref, one per commit, each asked of the file its commit changed.
    const atRef = async (commits: Array<{ commit: string; path: string }>): Promise<AtRefPhase> => {
      const builds = git.modelBuilds;
      const heap = heapUsed();
      const start = performance.now();
      for (const c of commits) {
        const answer = await svc.canReadAtRef(WORKSPACE, c.commit, READER, c.path);
        if (answer === null) throw new Error(`no access model could be read at ${c.commit}`);
      }
      const totalMs = round(performance.now() - start);
      return { commits: commits.length, modelsBuilt: git.modelBuilds - builds, heapGrowthBytes: heapUsed() - heap, totalMs };
    };
    const atRefUnchanged = await atRef(kb.unchangedCommits);
    const atRefAccessChanged = await atRef(kb.accessCommits);

    const cpus = os.cpus();
    return {
      options: opts,
      files: kb.files.size,
      headCommit: kb.headCommit,
      places: kb.places,
      generateMs,
      headMapBytes,
      seedRowBytes: Buffer.byteLength(JSON.stringify({ commit: seed.commit, declaring: seed.declaring })),
      seedDeclaring: seed.declaring.length,
      singleRead: timing(single),
      batchRead: { ...timing(batch), entries: bulkPaths.length },
      coldMap: timing(cold),
      atRefUnchanged,
      atRefAccessChanged,
      gcForced: gc !== undefined,
      machine: { node: process.version, platform: `${process.platform}-${process.arch}`, cpu: cpus[0]?.model ?? 'unknown', cpus: cpus.length },
    };
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
const kib = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`;

/** The report as the lines a person reads, and copies into a pull request. */
export function formatReport(r: MeasureReport): string {
  const p = r.places;
  const t = (x: Timing) => `median ${x.medianMs} ms, p95 ${x.p95Ms} ms over ${x.rounds} rounds`;
  const phase = (x: AtRefPhase) =>
    `${x.commits} commits: ${x.modelsBuilt} access model${x.modelsBuilt === 1 ? '' : 's'} built, heap grew ${mb(x.heapGrowthBytes)}, ${x.totalMs} ms in all`;
  return [
    `Access map measured on a synthetic knowledge base (seed ${r.options.seed})`,
    `  files                         ${r.files} (bulk folder of ${r.options.bulk}), head ${r.headCommit.slice(0, 12)}, built in ${r.generateMs} ms`,
    `  R, places that declare access ${p.total} = ${p.rolesFile} roles file + ${p.groupsFile} groups file + ${p.accessFiles} access.md + ${p.ownEntryFiles} files with own entries + ${p.pluginManifests} plugin manifest`,
    `  head map in memory            ${mb(r.headMapBytes)}${r.gcForced ? '' : ' (no forced collection: run under node --expose-gc)'}`,
    `  stored seed row               ${kib(r.seedRowBytes)} (${r.seedDeclaring} declaring file versions)`,
    `  single read check             ${t(r.singleRead)}`,
    `  batch check, ${r.batchRead.entries} entries     ${t(r.batchRead)}`,
    `  first map built cold          ${t(r.coldMap)}`,
    `  gates at a ref, no access change   ${phase(r.atRefUnchanged)}`,
    `  gates at a ref, one access change  ${phase(r.atRefAccessChanged)}`,
    `  machine                       node ${r.machine.node}, ${r.machine.platform}, ${r.machine.cpus} × ${r.machine.cpu}`,
  ].join('\n');
}

// ── The command line ───────────────────────────────────────────────────────

const FLAGS: Record<string, keyof MeasureOptions> = {
  '--seed': 'seed',
  '--files': 'files',
  '--bulk': 'bulk',
  '--access-files': 'accessFiles',
  '--own-entries': 'ownEntries',
  '--unchanged-commits': 'unchangedCommits',
  '--access-commits': 'accessCommits',
  '--rounds': 'rounds',
};

/** The command's flags over `FULL_SIZE`. A value the run cannot honour is refused by the generator's one check. */
export function parseMeasureArgs(argv: readonly string[]): { options: MeasureOptions; json: boolean } {
  const options: Record<keyof MeasureOptions, number> = { ...FULL_SIZE };
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    if (flag === '--') continue;
    if (flag === '--json') {
      json = true;
      continue;
    }
    const key = Object.hasOwn(FLAGS, flag) ? FLAGS[flag] : undefined;
    const value = argv[i + 1];
    if (!key) throw new MeasureSetupError(`unknown flag ${flag}; the flags are --json and ${Object.keys(FLAGS).join(', ')}.`);
    if (value === undefined || !/^\d+$/.test(value)) throw new MeasureSetupError(`${flag} takes a whole number.`);
    options[key] = Number(value);
    i++;
  }
  return { options, json };
}

/**
 * The command `measure:access-map`, as the exit code it ends with: 0 when
 * it reported, 2 when the command itself was wrong or git is missing (the
 * sentence goes to `err`), 1 when the measurement failed.
 */
export async function runMeasureCli(
  argv: readonly string[],
  io: { out: (line: string) => void; err: (line: unknown) => void },
  measure: (opts: MeasureOptions) => Promise<MeasureReport> = measureAccessMap,
): Promise<number> {
  try {
    const { options, json } = parseMeasureArgs(argv);
    const report = await measure(options);
    io.out(json ? JSON.stringify(report, null, 2) : formatReport(report));
    return 0;
  } catch (err) {
    if (err instanceof MeasureSetupError) {
      io.err(`measure:access-map: ${err.message}`);
      return 2;
    }
    io.err(err);
    return 1;
  }
}
