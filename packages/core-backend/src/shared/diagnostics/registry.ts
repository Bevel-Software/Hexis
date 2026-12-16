import { sep } from 'node:path';

/**
 * In-memory counters behind the admin diagnostics snapshot.
 *
 * Everything here is a small map or ring in this process. Nothing reads a
 * file, starts a git process or calls the network. The parts that fill the
 * registry (the git runner, the cache builder and the request middleware)
 * only add and remove entries. Entries hold names and numbers, never a URL,
 * a query string, an email or a path after `--`.
 */

const WINDOW_MS = 60_000;
const RECENT_LIMIT = 50;
/** Hard ceiling for the 60 s git window, so a storm cannot grow it without bound. */
const GIT_WINDOW_CAP = 20_000;

export interface RunningGit {
  readonly subcommand: string;
  readonly flags: readonly string[];
  readonly workspace: string;
  readonly ageMs: number;
}

export interface GitSubcommandStat {
  readonly subcommand: string;
  readonly count: number;
  readonly totalMs: number;
}

export interface CacheBuildScope {
  readonly cache: string;
  readonly workspaceId?: string;
  readonly generation: number;
}

export interface BuildInFlight extends CacheBuildScope {
  readonly build: number;
  readonly ageMs: number;
}

export interface BuildFinished extends CacheBuildScope {
  readonly build: number;
  readonly durationMs: number;
  readonly ok: boolean;
}

export interface RequestView {
  readonly method: string;
  /** The matched route pattern, such as `/api/plugins/:id`. Never the URL. */
  readonly route: string;
  readonly userId: string | null;
  readonly ageMs: number;
  readonly steps: Readonly<Record<string, { ms: number; count: number }>>;
}

export interface SlowRequest extends RequestView {
  readonly status: number;
}

/** What a request registers. Read lazily, so a route that matches later still shows its pattern. */
export interface RequestProbe {
  readonly method: string;
  route(): string;
  userId(): string | null;
  startedAt: number;
  steps(): Iterable<[string, { ms: number; count: number }]>;
}

/**
 * The part of a git argument list that may be shown: flags only. A leading
 * `-c key=value` pair (the credential helper rides there) and a leading
 * `-C <dir>` pair are dropped. Every argument after `--` is dropped. A long
 * flag keeps its name and loses any `=value`. A short flag keeps only its
 * first letter, so an attached value (a URL, a message) cannot show. A bare
 * word after the subcommand (a ref, a URL, a pathspec) is dropped, because
 * it can hold a path or a URL with credentials.
 */
export function describeGitArgs(args: readonly string[]): { subcommand: string; flags: string[] } {
  let i = 0;
  while (i < args.length && (args[i] === '-c' || args[i] === '-C')) i += 2;
  const subcommand = (args[i] ?? 'git').split('=')[0] ?? 'git';
  const flags: string[] = [];
  for (let j = i + 1; j < args.length; j++) {
    const arg = args[j] as string;
    if (arg === '--') break;
    if (arg === '-c') {
      j++;
      continue;
    }
    if (arg.startsWith('--')) flags.push(arg.split('=')[0] as string);
    else if (arg.startsWith('-')) flags.push(arg.slice(0, 2));
  }
  return { subcommand, flags };
}

/**
 * A workspace label from a working directory: its last two segments
 * (`<workspaceId>/<kb dir>` in the workspaces root). Enough to tell the
 * workspaces apart. The root and the home directory stay out.
 */
export function workspaceLabel(cwd: string): string {
  const parts = cwd.split(sep).filter(Boolean);
  return parts.slice(-2).join('/') || '/';
}

export class DiagnosticsRegistry {
  private nextGit = 0;
  private nextBuild = 0;
  private nextTrack = 0;
  private nextRequest = 0;
  private readonly git = new Map<number, { subcommand: string; flags: string[]; workspace: string; startedAt: number }>();
  private gitDone: Array<{ subcommand: string; endedAt: number; ms: number }> = [];
  private readonly builds = new Map<number, CacheBuildScope & { build: number; startedAt: number }>();
  private readonly buildsDone: BuildFinished[] = [];
  private readonly requests = new Map<number, RequestProbe>();
  private readonly slow: SlowRequest[] = [];
  private readonly sseSources = new Set<() => number>();

  constructor(private readonly now: () => number = () => globalThis.performance.now()) {}

  /** Start counting a git process. Call the result once, when it ends. */
  trackGit(workspace: string, args: readonly string[]): () => void {
    const id = ++this.nextGit;
    const { subcommand, flags } = describeGitArgs(args);
    const startedAt = this.now();
    this.git.set(id, { subcommand, flags, workspace, startedAt });
    return () => {
      if (!this.git.delete(id)) return;
      const endedAt = this.now();
      this.gitDone.push({ subcommand, endedAt, ms: endedAt - startedAt });
      // Cheap on the hot path: trim in one batch, only when the ring is full.
      if (this.gitDone.length > GIT_WINDOW_CAP) this.gitDone = this.gitDone.slice(-Math.floor(GIT_WINDOW_CAP * 0.9));
    };
  }

  private pruneGit(at: number): void {
    let drop = 0;
    while (drop < this.gitDone.length && at - (this.gitDone[drop] as { endedAt: number }).endedAt > WINDOW_MS) drop++;
    if (drop > 0) this.gitDone = this.gitDone.slice(drop);
  }

  gitRunning(): RunningGit[] {
    const at = this.now();
    return [...this.git.values()]
      .map((g) => ({ subcommand: g.subcommand, flags: g.flags, workspace: g.workspace, ageMs: Math.round(at - g.startedAt) }))
      .sort((a, b) => b.ageMs - a.ageMs);
  }

  gitStats(): GitSubcommandStat[] {
    const at = this.now();
    this.pruneGit(at);
    const by = new Map<string, { count: number; totalMs: number }>();
    for (const d of this.gitDone) {
      const s = by.get(d.subcommand) ?? { count: 0, totalMs: 0 };
      s.count++;
      s.totalMs += d.ms;
      by.set(d.subcommand, s);
    }
    return [...by.entries()]
      .map(([subcommand, s]) => ({ subcommand, count: s.count, totalMs: Math.round(s.totalMs) }))
      .sort((a, b) => b.totalMs - a.totalMs);
  }

  /** Start counting a cache build. Call the result once, with whether it succeeded. */
  trackCacheBuild(build: number, scope: CacheBuildScope): (ok: boolean) => void {
    const startedAt = this.now();
    // Keyed by a tracking id of our own, so callers that reuse or mix build
    // numbers cannot overwrite each other's in-flight entry.
    const id = ++this.nextTrack;
    const entry = { cache: scope.cache, workspaceId: scope.workspaceId, generation: scope.generation, build, startedAt };
    this.builds.set(id, entry);
    return (ok) => {
      if (!this.builds.delete(id)) return;
      this.buildsDone.push({
        cache: entry.cache,
        workspaceId: entry.workspaceId,
        generation: entry.generation,
        build,
        durationMs: Math.round(this.now() - startedAt),
        ok,
      });
      if (this.buildsDone.length > RECENT_LIMIT) this.buildsDone.shift();
    };
  }

  /** The next build number, for a caller that has none of its own. */
  nextBuildNumber(): number {
    return ++this.nextBuild;
  }

  buildsInFlight(): BuildInFlight[] {
    const at = this.now();
    return [...this.builds.values()]
      .map((b) => ({ cache: b.cache, workspaceId: b.workspaceId, generation: b.generation, build: b.build, ageMs: Math.round(at - b.startedAt) }))
      .sort((a, b) => b.ageMs - a.ageMs);
  }

  recentBuilds(): BuildFinished[] {
    return [...this.buildsDone].reverse();
  }

  /** Start counting a request. Call the result once, when the response ends. */
  trackRequest(probe: RequestProbe): (outcome: { status: number; slow: boolean }) => void {
    const id = ++this.nextRequest;
    this.requests.set(id, probe);
    return ({ status, slow }) => {
      if (!this.requests.delete(id)) return;
      if (!slow) return;
      this.slow.push({ ...this.view(probe, this.now()), status });
      if (this.slow.length > RECENT_LIMIT) this.slow.shift();
    };
  }

  private view(probe: RequestProbe, at: number): RequestView {
    const steps: Record<string, { ms: number; count: number }> = {};
    for (const [name, s] of probe.steps()) steps[name] = { ms: Math.round(s.ms), count: s.count };
    return { method: probe.method, route: probe.route(), userId: probe.userId(), ageMs: Math.round(at - probe.startedAt), steps };
  }

  requestsInFlight(): RequestView[] {
    const at = this.now();
    return [...this.requests.values()].map((p) => this.view(p, at)).sort((a, b) => b.ageMs - a.ageMs);
  }

  /** The age of the oldest request in flight, or 0. Cheap: no allocation per entry. */
  oldestRequestAgeMs(): number {
    const at = this.now();
    let oldest = 0;
    for (const p of this.requests.values()) oldest = Math.max(oldest, at - p.startedAt);
    return Math.round(oldest);
  }

  recentSlowRequests(): SlowRequest[] {
    return [...this.slow].reverse();
  }

  /** Register a source of SSE session counts. Returns the remover. */
  addSseSessionSource(count: () => number): () => void {
    this.sseSources.add(count);
    return () => {
      this.sseSources.delete(count);
    };
  }

  sseSessions(): number {
    let total = 0;
    for (const source of this.sseSources) {
      try {
        total += source();
      } catch {
        // One failing source must not break the whole snapshot.
      }
    }
    return total;
  }

  /** Drop everything. For tests. */
  reset(): void {
    this.git.clear();
    this.gitDone = [];
    this.builds.clear();
    this.buildsDone.length = 0;
    this.requests.clear();
    this.slow.length = 0;
    this.sseSources.clear();
  }
}

/** The process-wide registry the hooks write to. */
export const diagnostics = new DiagnosticsRegistry();
