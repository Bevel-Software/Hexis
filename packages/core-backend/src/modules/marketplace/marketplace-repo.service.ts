import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { WorkspaceMutex } from '../kb-fs/index.js';
import type { IKeyedLock } from '../../contracts/state/index.js';
import { LOCKS } from '../../contracts/locks.js';
import type { VirtualTree } from '../plugins/index.js';
import { type IGitRunner } from '../../shared/git.contract.js';

/** The sidecar format tag; see `readSidecar` for why it exists. */
const SIDECAR_FORMAT = 'index1';

/** What the repo service asks the compiler for — the one seam it has. */
export interface MarketplaceCompiler {
  sourceCommit(): Promise<string>;
  compileFor(
    audience: { userEmail: string },
    /** The commit the tree is compiled from, when the caller already read it. */
    sourceCommit?: string,
  ): Promise<VirtualTree & { sourceCommit: string }>;
}

export interface EnsureResult {
  /** The git namespace the caller's tree lives in. */
  namespace: string;
  /** True when a new commit was written this call. */
  compiled: boolean;
  sourceCommit: string;
}

/**
 * ONE bare repository, ONE git namespace per caller.
 *
 * Every person's compiled marketplace is a branch in its own namespace
 * (`refs/namespaces/<ns>/refs/heads/main`), which is exactly what git
 * namespaces exist for (gitnamespaces(7)): `git http-backend` run with
 * `GIT_NAMESPACE=<ns>` advertises only that namespace's refs, so a clone sees
 * a repository whose `main` is their tree and nothing else — while every
 * identical skill across callers is one blob in one object store.
 *
 * Freshness is LAZY and keyed on the knowledge base's default-branch commit:
 * every input to a compile (skills, manifests, access rules, roles, groups)
 * lives in that repository, so "same source commit" means "same answer".
 * The last compiled source per namespace sits in a sidecar file rather than
 * a commit trailer, so an unchanged tree costs no commit and no re-check.
 *
 * Each recompile appends a commit whose parent is the namespace's current
 * head, so a client's `git pull` is always a fast-forward — including when
 * access was withdrawn and files vanish. Writes go through git plumbing
 * against a temporary index: no working tree of the bare repo, no checkout.
 *
 * Read-only by construction: `http.receivepack` is pinned off (http-backend
 * would otherwise enable pushes for an authenticated REMOTE_USER), and the
 * route refuses the receive-pack service before git ever sees it.
 *
 * The SAME namespaces serve the metadata/content interface: see
 * `MarketplaceDeliveryService`, which reads them at the head `headFor` gives.
 */
export class MarketplaceRepoService {
  private readonly locks: WorkspaceMutex;
  private initialised: Promise<void> | null = null;

  constructor(
    /** Absolute path of the bare repository (created on first use). */
    readonly repoDir: string,
    private readonly compiler: MarketplaceCompiler,
    /** How git is run — see `shared/git.contract.ts`. */
    private readonly gitRunner: IGitRunner,
    private readonly committer: { name: string; email: string } = {
      name: 'Hexis',
      email: 'hexis@localhost',
    },
    /** The deployment's lock: one writer per caller namespace, across workers. */
    sharedLocks?: IKeyedLock,
  ) {
    this.locks = new WorkspaceMutex(LOCKS.marketplaceNamespace, sharedLocks);
  }

  /** The directory `GIT_PROJECT_ROOT` points at, and the repo's name under it. */
  get projectRoot(): string {
    return path.dirname(this.repoDir);
  }
  get repoName(): string {
    return path.basename(this.repoDir);
  }

  /** The namespace for a user id — one path segment, stable, opaque. */
  static namespaceFor(userId: string): string {
    return `u-${userId.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120)}`;
  }

  async ensureRepo(): Promise<void> {
    this.initialised ??= (async () => {
      await fs.mkdir(this.projectRoot, { recursive: true });
      const isRepo = await fs
        .access(path.join(this.repoDir, 'HEAD'))
        .then(() => true, () => false);
      if (!isRepo) await this.git(['init', '--bare', '--quiet', this.repoDir]);
      await this.git(['-C', this.repoDir, 'config', 'http.receivepack', 'false']);
      await this.git(['-C', this.repoDir, 'config', 'http.uploadpack', 'true']);
      // Dumb-HTTP object reads are not part of the delivery surface: the git
      // route serves the smart protocol's two read endpoints and nothing else
      // (see git-http.routes.ts), so the file-level fallback is pinned off too.
      await this.git(['-C', this.repoDir, 'config', 'http.getanyfile', 'false']);
      await fs.mkdir(this.sidecarDir(), { recursive: true });
    })().catch((err: unknown) => {
      // A failed initialisation is retried by the next request, not
      // remembered until restart: a volume that was briefly unavailable must
      // not turn every later fetch into a 500.
      this.initialised = null;
      throw err;
    });
    await this.initialised;
  }

  /**
   * Bring the caller's namespace up to the knowledge base's current commit,
   * compiling only when it moved. Serialised per namespace: two fetches
   * arriving together compile once.
   */
  async ensureCompiled(user: { id: string; email: string }): Promise<EnsureResult> {
    await this.ensureRepo();
    const namespace = MarketplaceRepoService.namespaceFor(user.id);
    return this.locks.run(`ns:${namespace}`, async () => {
      const last = await this.readSidecar(namespace);
      const head = await this.headOf(namespace);
      let current = await this.compiler.sourceCommit();
      if (last === current && head !== null) {
        // Unchanged source is still a served namespace: its HEAD is checked
        // on every fetch (a read) and written only when it is missing, so a
        // crash after an earlier branch update cannot leave a clone that sees
        // no default branch — and the cache hit stays a read on a healthy repo.
        await this.ensureHead(namespace);
        return { namespace, compiled: false, sourceCommit: current };
      }

      // The commit just read is the one the tree is stamped with: a second
      // read that failed would otherwise record a placeholder as the compiled
      // source and make every later fetch recompile. And the checkout can
      // move WHILE we compile from it (a merge landing mid-read), so the
      // commit is re-read afterwards: a tree stamped with a commit it was
      // not compiled from would freeze that caller on a stale tree until the
      // next change. Bounded — a checkout that moves on every attempt is
      // served the latest attempt rather than never.
      let tree = await this.compiler.compileFor({ userEmail: user.email }, current);
      for (let attempt = 0; attempt < 3; attempt++) {
        const after = await this.compiler.sourceCommit();
        if (after === current) break;
        current = after;
        tree = await this.compiler.compileFor({ userEmail: user.email }, current);
      }
      const sha = await this.commitTree(namespace, tree, head);
      await this.writeSidecar(namespace, tree.sourceCommit);
      return { namespace, compiled: sha !== head, sourceCommit: tree.sourceCommit };
    });
  }

  /**
   * The caller's namespace and its head commit, compiled if stale — what the
   * GitHub-shaped REST surface (the Cowork path) reads instead of cloning.
   */
  async headFor(user: { id: string; email: string }): Promise<{ namespace: string; sha: string }> {
    const { namespace } = await this.ensureCompiled(user);
    const sha = await this.headOf(namespace);
    if (!sha) throw new Error(`namespace ${namespace} has no head after compiling`);
    return { namespace, sha };
  }

  /** One commit as the REST surface describes it. */
  async describeCommit(sha: string): Promise<{
    sha: string;
    tree: string;
    message: string;
    authorName: string;
    authorEmail: string;
    date: string;
  }> {
    assertObjectId(sha);
    const { stdout } = await this.git(['-C', this.repoDir, 'log', '-1', '--format=%H%n%T%n%an%n%ae%n%aI%n%B', sha]);
    const [full, tree, authorName, authorEmail, date, ...rest] = stdout.split('\n');
    return {
      sha: full ?? sha,
      tree: tree ?? '',
      message: rest.join('\n').trim(),
      authorName: authorName ?? '',
      authorEmail: authorEmail ?? '',
      date: date ?? '',
    };
  }

  /**
   * Whether `sha` is the namespace's head or one of its ancestors — the only
   * commits a caller may read as that namespace. The object store is shared
   * across everyone, so a sha alone is never enough.
   */
  async contains(namespace: string, sha: string): Promise<boolean> {
    if (!looksLikeObjectId(sha)) return false;
    const head = await this.headOf(namespace);
    if (!head) return false;
    // Two questions with two answers each, and only "no" is ever silent:
    // a commit git does not have is simply not contained; a commit it has
    // is an ancestor (exit 0) or not (exit 1); anything else — a corrupt
    // store, a lock, a bad ref — is a failure the caller must hear about,
    // not a 404 wearing its clothes.
    try {
      await this.git(['-C', this.repoDir, 'rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
    } catch (err) {
      if (exitCodeOf(err) === 1) return false;
      throw err;
    }
    try {
      await this.git(['-C', this.repoDir, 'merge-base', '--is-ancestor', sha, head]);
      return true;
    } catch (err) {
      if (exitCodeOf(err) === 1) return false;
      throw err;
    }
  }

  /** The tree at `sha` as a zip stream, every path under `prefix/`. Check {@link contains} first. */
  archiveZip(sha: string, prefix: string): ChildProcess {
    assertObjectId(sha);
    return spawn('git', ['-C', this.repoDir, 'archive', '--format=zip', `--prefix=${prefix}/`, sha], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  // --- internal --------------------------------------------------------------

  private refOf(namespace: string): string {
    return `refs/namespaces/${namespace}/refs/heads/main`;
  }

  private async headOf(namespace: string): Promise<string | null> {
    try {
      const { stdout } = await this.git(['-C', this.repoDir, 'rev-parse', '--verify', '--quiet', this.refOf(namespace)]);
      return stdout.trim() || null;
    } catch (err) {
      // "No such ref" is the answer this null stands for, and `rev-parse
      // --verify --quiet` says it with exit code 1 and nothing else. Every
      // other failure — a deadline, a repository git cannot open, a spawn that
      // never ran — is not an answer about the ref, and read as one it would
      // have `ensureCompiled` start a namespace's history over on top of the
      // one it has.
      if (exitCodeOf(err) !== 1) throw err;
      return null;
    }
  }

  /**
   * Write `tree` as a commit on the namespace's branch. Materialises the
   * virtual tree into a scratch directory, stages it into a throwaway index
   * against the bare object store, and commits — no working tree involved.
   * When the tree hash equals the head's, nothing is committed.
   */
  private async commitTree(
    namespace: string,
    tree: VirtualTree & { sourceCommit: string },
    parent: string | null,
  ): Promise<string> {
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-marketplace-'));
    // The throwaway index lives BESIDE the scratch worktree, never inside it:
    // staging reads the worktree, and the index (and its lock) must not be
    // mistaken for compiled content.
    const indexDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-marketplace-index-'));
    try {
      const paths: string[] = [];
      for (const [rel, bytes] of tree.files) {
        // The compiler sanitises every segment it invents, but the tree is
        // built from repository content, so the sink checks containment
        // itself: nothing is written outside the scratch directory.
        const abs = path.resolve(scratch, rel);
        if (!abs.startsWith(scratch + path.sep)) {
          throw new Error(`refusing to materialise "${rel}": escapes the scratch tree`);
        }
        if (/[\r\n]/.test(rel)) {
          // The staging plumbing names files one per line; such a name could
          // not survive, so refuse it rather than stage a mangled tree.
          throw new Error(`refusing to materialise "${rel}": the staging plumbing cannot carry a line break`);
        }
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, bytes);
        paths.push(rel);
      }
      // Stage with PLUMBING, not `git add`: `add` applies ignore rules,
      // autocrlf and any in-tree `.gitattributes` filter or EOL rule, so a
      // plugin that ships those files would reach git as different bytes than
      // the compiler hashed. `hash-object --no-filters --stdin-paths` names
      // every file in one process (two for the whole staging: one to hash,
      // one to index), and `update-index --index-info` writes the returned
      // ids straight into the index: no filter, no ignore rule, no EOL
      // conversion ever touches the bytes. Modes are plain 100644: a virtual
      // tree carries no executable bit, and none of this content is one.
      const index = path.join(indexDir, 'index');
      const env = { ...process.env, GIT_INDEX_FILE: index, GIT_DIR: this.repoDir };
      const shas =
        paths.length === 0
          ? []
          : (await this.git(['hash-object', '-w', '--no-filters', '--stdin-paths'], { cwd: scratch, env, input: `${paths.join('\n')}\n` }))
              .stdout.split('\n')
              .filter((line) => line !== '');
      if (shas.length !== paths.length) {
        throw new Error(`git hash-object returned ${shas.length} object ids for ${paths.length} files`);
      }
      const info = paths.map((rel, i) => `100644 ${shas[i] ?? ''}\t${rel}\0`).join('');
      await this.git(['update-index', '-z', '--index-info'], { cwd: scratch, env, input: info });
      const treeSha = (await this.git(['write-tree'], { env })).stdout.trim();
      if (parent) {
        const parentTree = (await this.git(['-C', this.repoDir, 'rev-parse', `${parent}^{tree}`])).stdout.trim();
        if (parentTree === treeSha) return parent;
      }
      const message = `Compile marketplace from ${tree.sourceCommit}\n\nHexis-Source-Commit: ${tree.sourceCommit}\n`;
      const commitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: this.committer.name,
        GIT_AUTHOR_EMAIL: this.committer.email,
        GIT_COMMITTER_NAME: this.committer.name,
        GIT_COMMITTER_EMAIL: this.committer.email,
      };
      const args = ['-C', this.repoDir, 'commit-tree', treeSha, '-m', message, ...(parent ? ['-p', parent] : [])];
      const sha = (await this.git(args, { env: commitEnv })).stdout.trim();
      // HEAD FIRST, then the branch: a symbolic ref may dangle, a branch
      // without a HEAD is a clone that checks out nothing. Ordered so that a
      // crash between the two leaves the recoverable state.
      await this.ensureHead(namespace);
      await this.git(['-C', this.repoDir, 'update-ref', this.refOf(namespace), sha, ...(parent ? [parent] : [])]);
      return sha;
    } finally {
      await fs.rm(scratch, { recursive: true, force: true });
      await fs.rm(indexDir, { recursive: true, force: true });
    }
  }

  /**
   * Point the namespace's HEAD at its branch — valid before the branch
   * exists. A read first: the symref is written only when absent or wrong,
   * so the common path touches nothing.
   */
  private async ensureHead(namespace: string): Promise<void> {
    const head = `refs/namespaces/${namespace}/HEAD`;
    const current = await this.git(['-C', this.repoDir, 'symbolic-ref', '--quiet', head]).then(
      (r) => r.stdout.trim(),
      () => null,
    );
    if (current === this.refOf(namespace)) return;
    await this.git(['-C', this.repoDir, 'symbolic-ref', head, this.refOf(namespace)]);
  }

  private sidecarDir(): string {
    return path.join(this.repoDir, 'hexis-namespaces');
  }

  /**
   * The sidecar's format is tagged, because the index-emitting compiler must
   * force ONE recompile per existing namespace: a sidecar from the previous
   * build holds a bare commit, which never matches the tag, so the first
   * fetch after an upgrade recompiles and the namespace gains
   * `marketplace-index.json`. The commit itself is unchanged by the upgrade:
   * only the missing index forces the one extra compile.
   */
  private async readSidecar(namespace: string): Promise<string | null> {
    try {
      const raw = (await fs.readFile(path.join(this.sidecarDir(), `${namespace}.json`), 'utf-8')).trim();
      return raw.startsWith(`${SIDECAR_FORMAT} `) ? raw.slice(SIDECAR_FORMAT.length + 1) : null;
    } catch {
      return null;
    }
  }

  private async writeSidecar(namespace: string, sourceCommit: string): Promise<void> {
    await fs.writeFile(path.join(this.sidecarDir(), `${namespace}.json`), `${SIDECAR_FORMAT} ${sourceCommit}`);
  }

  /**
   * Every command names the bare repository with `-C`, so the working
   * directory only has to be somewhere that EXISTS: the process's own, as
   * before. Not the repository — the first command ever run here is the `init`
   * that creates it, and a spawn into a directory that is not there fails as
   * `ENOENT` on git itself, which reads as git being missing. The plumbing
   * that reads a scratch checkout passes its own `cwd`.
   */
  private git(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {}) {
    return this.gitRunner.run(opts.cwd ?? process.cwd(), args, { env: opts.env, input: opts.input });
  }
}

/** The exit code a git failure carries, or null when the process never ran. */
function exitCodeOf(err: unknown): number | null {
  const code = (err as { exitCode?: unknown } | null)?.exitCode;
  return typeof code === 'number' ? code : null;
}

function looksLikeObjectId(sha: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha);
}

function assertObjectId(sha: string): void {
  // An object id is the only thing these commands accept as a revision — a
  // ref name, an option, anything git would interpret, is refused before it
  // reaches the argument list.
  if (!looksLikeObjectId(sha)) throw new Error(`not an object id: ${sha}`);
}
