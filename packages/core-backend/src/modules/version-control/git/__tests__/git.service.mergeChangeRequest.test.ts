import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { AuthUser, FilesChange } from '@bevel-software/platform-shared';
import type { WorkspaceService } from '../../../workspace/index.js';
import type { IGitRunner } from '../../../../shared/git.contract.js';
import type { ILogger } from '../../../../shared/logger.contract.js';
import { setLogger } from '../../../../shared/logging.js';
import type { IAccessControl } from '../../../access/index.js';
import { VersionControlHooks } from '../../version-control-hooks.js';
import { GitService } from '../git.service.js';
import { NodeGitRunner } from '../node-git-runner.js';
import { mergeCommitSubject } from '../merge-commit.js';

const execFileAsync = promisify(execFile);
const BASE = 'current-company-state';
const USER: AuthUser = { id: 'u1', email: 'alice@example.com', name: 'Alice' };

async function runGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Seed', GIT_AUTHOR_EMAIL: 's@x.com',
      GIT_COMMITTER_NAME: 'Seed', GIT_COMMITTER_EMAIL: 's@x.com',
    },
  });
}
async function gitOut(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.toString();
}

function stubWorkspaceService(baseWsId: string, baseRepo: string): WorkspaceService {
  return {
    getWorkspacePath: async (id: string) => {
      if (id !== baseWsId) throw new Error(`unexpected workspace ${id}`);
      return path.dirname(baseRepo);
    },
  } as unknown as WorkspaceService;
}

/**
 * Bare upstream seeded on BASE with `files`, plus a base-branch workspace clone
 * laid out like prod (`<root>/<wsId>/knowledge-base`). Returns handles for
 * building feature branches and inspecting the merged remote.
 */
async function seed(root: string, baseFiles: Record<string, string>) {
  const upstream = path.join(root, 'upstream.git');
  await runGit(root, ['init', '--bare', '-b', BASE, upstream]);
  const seedDir = path.join(root, '.seed');
  await fs.mkdir(seedDir);
  await runGit(seedDir, ['init', '-b', BASE]);
  await runGit(seedDir, ['remote', 'add', 'origin', upstream]);
  for (const [name, content] of Object.entries(baseFiles)) {
    await fs.mkdir(path.dirname(path.join(seedDir, name)), { recursive: true });
    await fs.writeFile(path.join(seedDir, name), content);
  }
  await runGit(seedDir, ['add', '-A']);
  await runGit(seedDir, ['commit', '-m', 'base']);
  await runGit(seedDir, ['push', 'origin', BASE]);

  const baseWsId = BASE;
  const baseRepo = path.join(root, baseWsId, 'knowledge-base');
  await fs.mkdir(path.join(root, baseWsId), { recursive: true });
  await runGit(root, ['clone', '-b', BASE, upstream, baseRepo]);
  return { upstream, seedDir, baseWsId, baseRepo };
}

/** Branch `name` off origin/BASE in a throwaway clone, apply `mutate`, push. */
async function pushFeatureBranch(
  root: string,
  upstream: string,
  name: string,
  mutate: (dir: string) => Promise<void>,
) {
  const dir = path.join(root, `feat-${name.replace(/\W/g, '_')}`);
  await runGit(root, ['clone', '-b', BASE, upstream, dir]);
  await runGit(dir, ['checkout', '-b', name]);
  await mutate(dir);
  await runGit(dir, ['add', '-A']);
  await runGit(dir, ['commit', '-m', `work on ${name}`]);
  await runGit(dir, ['push', '-u', 'origin', name]);
}

describe('GitService.mergeChangeRequest', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-merge-cr-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  });

  it('merges a feature branch into base and pushes the merge commit', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
      await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
    });

    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const result = await git.mergeChangeRequest(
      baseWsId, 'alice/add', BASE, { subject: 'Add feature (#1)', body: 'Merged via Bevel' }, USER,
    );

    expect(result.kind).toBe('merged');
    if (result.kind !== 'merged') return;
    expect(result.sha).toMatch(/^[0-9a-f]{40}$/);
    // A commit of this request's own was written: it IS the state the target is
    // left at here, and it is what the row may record as the merge commit.
    expect(result.mergeCommit).toBe(result.sha);

    // The merge landed on origin/BASE: a fresh clone sees the feature file and a
    // merge commit authored by the human triggerer.
    const verify = path.join(root, 'verify');
    await runGit(root, ['clone', '-b', BASE, upstream, verify]);
    const merged = await fs.readFile(path.join(verify, 'feature.md'), 'utf8');
    expect(merged.replace(/\r\n/g, '\n')).toBe('new content\n');
    const log = await gitOut(verify, ['log', '-1', '--format=%an <%ae>%n%s']);
    expect(log).toContain('Alice <alice@example.com>');
    expect(log).toContain('Add feature (#1)');
  });

  describe("reports to the target's access model the head its reset moves over", () => {
    /** Each report with the model it went to: the target's is the only right one. */
    function recording() {
      const reports: Array<
        { ws: string; kind: 'paths'; paths: string[] } | { ws: string; kind: 'head'; from: string | null; to: string }
      > = [];
      const accessControl = {
        filesChanged: (ws: string, paths: readonly string[]) => {
          if (paths.length > 0) reports.push({ ws, kind: 'paths', paths: [...paths] });
        },
        // The service ignores a head that did not move.
        headMoved: (ws: string, from: string | null, to: string) => {
          if (from !== to) reports.push({ ws, kind: 'head', from, to });
        },
      } as unknown as IAccessControl;
      return { reports, accessControl };
    }

    it('a clone behind the published target: the move to it is reported before the merge lands', async () => {
      const { upstream, seedDir, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      const localHead = (await gitOut(baseRepo, ['rev-parse', 'HEAD'])).trim();
      // A rule change published by another clone: this one never pulled it.
      await fs.mkdir(path.join(seedDir, 'Team'), { recursive: true });
      await fs.writeFile(path.join(seedDir, 'Team', 'access.md'), '---\nread:\n  - Everyone\n---\n');
      await runGit(seedDir, ['add', '-A']);
      await runGit(seedDir, ['commit', '-m', 'team rules']);
      await runGit(seedDir, ['push', 'origin', BASE]);
      const published = (await gitOut(upstream, ['rev-parse', BASE])).trim();
      await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
        await fs.writeFile(path.join(dir, 'feature.md'), 'new\n');
      });
      const { reports, accessControl } = recording();
      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext(), undefined, accessControl);

      const result = await git.mergeChangeRequest(baseWsId, 'alice/add', BASE, { subject: 'Add (#1)', body: 'Merged via Bevel' }, USER);

      expect(result.kind).toBe('merged');
      // The move to the published tip, then the merged bytes as they land in
      // the tree, then the commit that pushed them (a second report of a path
      // re-reads it, nothing more).
      expect(reports).toEqual([
        { ws: baseWsId, kind: 'head', from: localHead, to: published },
        { ws: baseWsId, kind: 'paths', paths: ['feature.md'] },
        { ws: baseWsId, kind: 'paths', paths: ['feature.md'] },
      ]);
    });

    it('a retry after a refused push: the merged bytes are reported when they land, and the reset reports the move off the discarded merge', async () => {
      const { upstream, seedDir, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
        await fs.writeFile(path.join(dir, 'feature.md'), 'new\n');
      });
      // Just before the first push a teammate's commit lands on the target, so
      // that push is refused and the merge is tried again on the new tip.
      const real = new NodeGitRunner();
      let pushes = 0;
      let firstMerge = '';
      const racing: IGitRunner = {
        defaultTimeoutMs: real.defaultTimeoutMs,
        credentials: real.credentials,
        run: (async (cwd: string, args: string[], opts?: unknown) => {
          if (args[0] === 'push' && pushes++ === 0) {
            firstMerge = (await gitOut(cwd, ['rev-parse', 'HEAD'])).trim();
            await fs.writeFile(path.join(seedDir, 'teammate.md'), 'meanwhile\n');
            await runGit(seedDir, ['add', '-A']);
            await runGit(seedDir, ['commit', '-m', 'teammate']);
            await runGit(seedDir, ['push', 'origin', BASE]);
          }
          return real.run(cwd, args, opts as never);
        }) as IGitRunner['run'],
      };
      const { reports, accessControl } = recording();
      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext(), undefined, accessControl, racing);

      const result = await git.mergeChangeRequest(baseWsId, 'alice/add', BASE, { subject: 'Add (#1)', body: 'Merged via Bevel' }, USER);

      expect(result.kind).toBe('merged');
      expect(pushes).toBe(2);
      const teammateTip = (await gitOut(upstream, ['rev-parse', `${BASE}~1`])).trim();
      expect(reports).toEqual([
        { ws: baseWsId, kind: 'paths', paths: ['feature.md'] },
        { ws: baseWsId, kind: 'head', from: firstMerge, to: teammateTip },
        { ws: baseWsId, kind: 'paths', paths: ['feature.md'] },
        { ws: baseWsId, kind: 'paths', paths: ['feature.md'] },
      ]);
    });

    it('a push that fails for good: the unpushed merge left in the tree has been reported', async () => {
      const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      await pushFeatureBranch(root, upstream, 'alice/rules', async (dir) => {
        await fs.mkdir(path.join(dir, 'Team'), { recursive: true });
        await fs.writeFile(path.join(dir, 'Team', 'access.md'), '---\nread:\n  - Everyone\n---\n');
      });
      // Not a refusal the merge retries: the push fails, and the merge
      // commit stays in the target's clone.
      const real = new NodeGitRunner();
      const failing: IGitRunner = {
        defaultTimeoutMs: real.defaultTimeoutMs,
        credentials: real.credentials,
        run: (async (cwd: string, args: string[], opts?: unknown) => {
          if (args[0] === 'push') throw new Error('remote: internal server error');
          return real.run(cwd, args, opts as never);
        }) as IGitRunner['run'],
      };
      const { reports, accessControl } = recording();
      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext(), undefined, accessControl, failing);

      await expect(
        git.mergeChangeRequest(baseWsId, 'alice/rules', BASE, { subject: 'Rules (#4)', body: 'Merged via Bevel' }, USER),
      ).rejects.toThrow(/internal server error/);

      await expect(fs.readFile(path.join(baseRepo, 'Team', 'access.md'), 'utf8')).resolves.toContain('Everyone');
      expect(reports).toEqual([{ ws: baseWsId, kind: 'paths', paths: ['Team/access.md'] }]);
    });
  });

  describe('reports the merge it lands through onCommitLanded, once, with every path it brought in', () => {
    const KB = 'knowledge-base';
    const sorted = (changes: FilesChange[]) => changes.map((c) => ({ ...c, paths: [...c.paths].sort() }));
    function listening(baseWsId: string, baseRepo: string, runner?: IGitRunner) {
      const hooks = new VersionControlHooks();
      const landed: FilesChange[] = [];
      hooks.onCommitLanded((change) => landed.push(change));
      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), hooks, testKbContext(), undefined, null, runner);
      return { git, landed };
    }

    it('names both ends of a rename and a non-ASCII name verbatim, after the push landed', async () => {
      const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n', 'keep.md': 'keep\n' });
      await pushFeatureBranch(root, upstream, 'alice/rename', async (dir) => {
        await runGit(dir, ['mv', 'base.md', 'renamed.md']);
        await fs.writeFile(path.join(dir, 'Ünïcode ñ.md'), 'ü\n');
      });
      const { git, landed } = listening(baseWsId, baseRepo);

      const result = await git.mergeChangeRequest(baseWsId, 'alice/rename', BASE, { subject: 'Rename (#2)', body: '' }, USER);

      expect(result.kind).toBe('merged');
      expect(sorted(landed)).toEqual([
        { workspaceId: baseWsId, branch: BASE, byUser: USER, paths: [`${KB}/base.md`, `${KB}/renamed.md`, `${KB}/Ünïcode ñ.md`] },
      ]);
    });

    it('reports nothing when there was nothing to merge', async () => {
      const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
        await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
      });
      const { git, landed } = listening(baseWsId, baseRepo);
      await git.mergeChangeRequest(baseWsId, 'alice/add', BASE, { subject: 'Add (#3)', body: '' }, USER);
      expect(landed).toHaveLength(1);

      // Again: the target already holds the source; no commit, no report.
      const again = await git.mergeChangeRequest(baseWsId, 'alice/add', BASE, { subject: 'Add (#3)', body: '' }, USER);
      expect(again.kind).toBe('merged');
      expect(landed).toHaveLength(1);
    });

    it('reports once when the first push is rejected and the retry lands — the attempt that was reset away is not announced', async () => {
      const { upstream, seedDir, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
        await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
      });
      // A runner like the real one, except that just before the first push a
      // teammate's commit lands on the target, so that push is rejected and
      // the merge is redone on the new tip.
      const real = new NodeGitRunner();
      let pushes = 0;
      const racing: IGitRunner = {
        defaultTimeoutMs: real.defaultTimeoutMs,
        credentials: real.credentials,
        run: (async (cwd: string, args: string[], opts?: unknown) => {
          if (args[0] === 'push' && pushes++ === 0) {
            await fs.writeFile(path.join(seedDir, 'teammate.md'), 'meanwhile\n');
            await runGit(seedDir, ['add', '-A']);
            await runGit(seedDir, ['commit', '-m', 'teammate']);
            await runGit(seedDir, ['push', 'origin', BASE]);
          }
          return real.run(cwd, args, opts as never);
        }) as IGitRunner['run'],
      };
      const { git, landed } = listening(baseWsId, baseRepo, racing);

      const result = await git.mergeChangeRequest(baseWsId, 'alice/add', BASE, { subject: 'Add (#4)', body: '' }, USER);

      expect(result.kind).toBe('merged');
      expect(pushes).toBe(2);
      expect(sorted(landed)).toEqual([{ workspaceId: baseWsId, branch: BASE, byUser: USER, paths: [`${KB}/feature.md`] }]);
    });
  });

  // cubic P1 on #347. When the target already contains the source there is
  // nothing to merge, so no commit is written and `sha` is the TARGET TIP —
  // whatever landed on the target last, which in a deployment that lands
  // everything through change requests is usually ANOTHER request's merge commit.
  // Answering `mergeCommit: null` is what stops the row recording it as this
  // request's own: a reader that took it would answer with that other request's
  // files under this request's number. The fixture puts request #1's merge commit
  // on the tip for exactly that reason.
  it('owns NO merge commit when there was nothing to merge, not even the one on the tip', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    // Another request lands first, so the target tip is a real merge commit whose
    // subject names #1.
    await pushFeatureBranch(root, upstream, 'bob/first', async (dir) => {
      await fs.writeFile(path.join(dir, 'first.md'), 'first\n');
    });
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const first = await git.mergeChangeRequest(
      baseWsId, 'bob/first', BASE, { subject: mergeCommitSubject('First', 1), body: 'x' }, USER,
      { appliedChangeNumber: 1 },
    );
    expect(first.kind).toBe('merged');

    // A branch the target already contains: branched and pushed with no commit of
    // its own, so the merge has nothing to do. (`pushFeatureBranch` always
    // commits, which is the one thing this case must not do.)
    const emptyDir = path.join(root, 'feat-empty');
    await runGit(root, ['clone', '-b', BASE, upstream, emptyDir]);
    await runGit(emptyDir, ['checkout', '-b', 'alice/empty']);
    await runGit(emptyDir, ['push', '-u', 'origin', 'alice/empty']);

    const result = await git.mergeChangeRequest(
      baseWsId, 'alice/empty', BASE,
      { subject: mergeCommitSubject('Nothing to do', 2), body: 'Merged via Bevel' }, USER,
      { appliedChangeNumber: 2 },
    );

    expect(result.kind).toBe('merged');
    if (result.kind !== 'merged') return;
    // Asked for #2's own merge commit and there is none — the one on the tip is
    // #1's, and it is not offered in its place.
    expect(result.mergeCommit).toBeNull();
    // The sha it reports is the target tip, which is #1's merge commit.
    const verify = path.join(root, 'verify-empty');
    await runGit(root, ['clone', '-b', BASE, upstream, verify]);
    expect((await gitOut(verify, ['rev-parse', 'HEAD'])).trim()).toBe(result.sha);
    expect(await gitOut(verify, ['log', '-1', '--format=%s'])).toContain('(#1)');
  });

  /**
   * cubic P2 on #347. The push and the row update are two steps, and a transient
   * database fault between them leaves the merge commit ON the target with the
   * row still open. The retry then finds nothing to merge — and if that answered
   * "no merge commit", the row would record none, and the request would be
   * permanently fileless (author-only) with the commit holding its files sitting
   * on the target unreferenced.
   */
  it('recovers the merge commit a previous attempt pushed but never recorded', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
      await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
    });

    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const merge = () =>
      git.mergeChangeRequest(
        baseWsId, 'alice/add', BASE,
        { subject: mergeCommitSubject('Add feature', 7), body: 'Merged via Bevel' }, USER,
        { appliedChangeNumber: 7 },
      );

    // Attempt one succeeds in git; imagine the row update failing right here.
    const first = await merge();
    expect(first.kind).toBe('merged');
    if (first.kind !== 'merged') return;
    const pushed = first.mergeCommit;
    expect(pushed).toBe(first.sha);

    // Attempt two: the target already contains the source, so nothing is staged
    // and no new commit is written — but #7 does own a merge commit, and it is
    // the one the first attempt pushed.
    const second = await merge();
    expect(second.kind).toBe('merged');
    if (second.kind !== 'merged') return;
    expect(second.mergeCommit).toBe(pushed);

    // Nothing new was pushed: the target is still at that same commit.
    const verify = path.join(root, 'verify-retry');
    await runGit(root, ['clone', '-b', BASE, upstream, verify]);
    expect((await gitOut(verify, ['rev-parse', 'HEAD'])).trim()).toBe(pushed);
  });

  // The same ownership question, asked WITHOUT a merge — the form the approval
  // gate needs, because the gate refuses the retry before any merge runs. It
  // must hold in the two conditions that are true by then: the source branch is
  // retired, and the clone asking is not the clone that pushed.
  it('finds the merge commit a request owns on the target from another clone, with no source branch left', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
      await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
    });
    // Cloned BEFORE the merge, so it can only know the commit by fetching.
    const staleWsId = 'stale';
    const staleRepo = path.join(root, staleWsId, 'knowledge-base');
    await fs.mkdir(path.join(root, staleWsId), { recursive: true });
    await runGit(root, ['clone', '-b', BASE, upstream, staleRepo]);

    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const merged = await git.mergeChangeRequest(
      baseWsId, 'alice/add', BASE,
      { subject: mergeCommitSubject('Add feature', 7), body: 'Merged via Bevel' }, USER,
      { appliedChangeNumber: 7 },
    );
    expect(merged.kind).toBe('merged');
    if (merged.kind !== 'merged') return;

    // Retired, as applying a change request retires it.
    await runGit(root, ['-C', upstream, 'branch', '-D', 'alice/add']);

    const stale = new GitService(stubWorkspaceService(staleWsId, staleRepo), new VersionControlHooks(), testKbContext());
    expect(await stale.appliedMergeCommitOnTarget(staleWsId, BASE, 7)).toBe(merged.mergeCommit);
    // A number nothing on the target was merged under owns nothing.
    expect(await stale.appliedMergeCommitOnTarget(staleWsId, BASE, 8)).toBeNull();
  });

  it('still finds the commit behind any number of newer merges on a busy target', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
      await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
    });
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const merged = await git.mergeChangeRequest(
      baseWsId, 'alice/add', BASE,
      { subject: mergeCommitSubject('Add feature', 7), body: 'Merged via Bevel' }, USER,
      { appliedChangeNumber: 7 },
    );
    expect(merged.kind).toBe('merged');
    if (merged.kind !== 'merged') return;

    // Twenty-five merges land on the target after it — more than the fixed
    // count the probe once stopped at, which left a stuck request on a busy
    // branch un-finalizable for good.
    const busy = path.join(root, 'busy');
    await runGit(root, ['clone', '-b', BASE, upstream, busy]);
    for (let i = 0; i < 25; i += 1) {
      await runGit(busy, ['checkout', '-b', `other-${i}`]);
      await fs.writeFile(path.join(busy, `other-${i}.md`), `${i}\n`);
      await runGit(busy, ['add', '-A']);
      await runGit(busy, ['commit', '-m', `work ${i}`]);
      await runGit(busy, ['checkout', BASE]);
      await runGit(busy, ['merge', '--no-ff', '-m', `Other change ${i} (#${100 + i})`, `other-${i}`]);
    }
    await runGit(busy, ['push', 'origin', BASE]);

    expect(await git.appliedMergeCommitOnTarget(baseWsId, BASE, 7)).toBe(merged.mergeCommit);
    // Twenty-five merges are a hundred and fifty git processes; slow on a
    // loaded Windows runner, so this one gets its own budget.
  }, 120_000);

  it('recognises a merge commit an earlier release wrote with the title unflattened, given the stored title', async () => {
    // Before titles were flattened, a title with a blank line put `(#N)` after
    // git's one-paragraph subject, and such rows read as author-only. The row
    // still holds the title, which is what names the commit now.
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
      await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
    });
    const title = 'Add feature\n\nand a note';
    const old = path.join(root, 'old-format');
    await runGit(root, ['clone', '-b', BASE, upstream, old]);
    await runGit(old, ['merge', '--no-ff', '-m', `${title} (#5)`, '-m', 'Merged via Bevel', 'origin/alice/add']);
    await runGit(old, ['push', 'origin', BASE]);
    const sha = (await gitOut(old, ['rev-parse', 'HEAD'])).trim();
    expect((await gitOut(old, ['log', '-1', '--format=%s'])).trim()).toBe('Add feature');

    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    // With the title: the commit is the request's own, on the target and by sha.
    expect(await git.appliedMergeCommitOnTarget(baseWsId, BASE, 5, title)).toBe(sha);
    expect(await git.appliedChangeShas(baseWsId, { number: 5, mergeSha: sha, title }))
      .toMatchObject({ baseSha: expect.any(String), headSha: expect.any(String) });
    // Without it, nothing vouches for a number that is not where the subject
    // rule looks — and another title does not either.
    expect(await git.appliedMergeCommitOnTarget(baseWsId, BASE, 5)).toBeNull();
    await expect(git.appliedChangeShas(baseWsId, { number: 5, mergeSha: sha })).rejects.toThrow(/not the merge commit/);
    expect(await git.appliedMergeCommitOnTarget(baseWsId, BASE, 5, 'Add feature')).toBeNull();
  });

  it('does not take a current-format commit of another request for one whose title merely contains its number', async () => {
    // Request 43, titled `Fix crash (#42)`, merges as `Fix crash (#42) (#43)`.
    // Asked for request 42 with the stored title `Fix crash`, the old-format
    // rule must refuse it: 42's number is not at the end of the line there.
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
      await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
    });
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const merged = await git.mergeChangeRequest(
      baseWsId, 'alice/add', BASE,
      { subject: mergeCommitSubject('Fix crash (#42)', 43), body: 'x' }, USER,
      { appliedChangeNumber: 43 },
    );
    expect(merged.kind).toBe('merged');
    if (merged.kind !== 'merged') return;
    expect(await git.appliedMergeCommitOnTarget(baseWsId, BASE, 43)).toBe(merged.mergeCommit);
    expect(await git.appliedMergeCommitOnTarget(baseWsId, BASE, 42, 'Fix crash')).toBeNull();
    await expect(git.appliedChangeShas(baseWsId, { number: 42, mergeSha: merged.sha, title: 'Fix crash' })).rejects.toThrow(
      /not the merge commit/,
    );
  });

  // One variable at a time, because the two halves of the P1 are not the same
  // claim. With the remote REACHABLE, a missing tracking ref is not a hazard at
  // all: the refresh names its destination explicitly, so it recreates the ref
  // and the walk has what it needs. With the remote UNREACHABLE, there is no
  // authority for an answer, and the stale ref the clone still holds must not be
  // scanned — what the caller does with a commit is record it as the request's
  // published state, and a ref it could not refresh may name a commit the
  // published branch no longer carries (cubic P1 on #347).
  it('recreates a missing tracking ref, and refuses to read a stale one', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
      await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
    });

    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const merged = await git.mergeChangeRequest(
      baseWsId, 'alice/add', BASE,
      { subject: mergeCommitSubject('Add feature', 7), body: 'Merged via Bevel' }, USER,
      { appliedChangeNumber: 7 },
    );
    expect(merged.kind).toBe('merged');
    if (merged.kind !== 'merged') return;
    // The commit IS in this clone, and origin/BASE names it.
    expect((await gitOut(baseRepo, ['rev-parse', `origin/${BASE}`])).trim()).toBe(merged.mergeCommit);

    // Variable 1: no tracking ref, remote reachable. The refresh brings it back.
    await runGit(baseRepo, ['update-ref', '-d', `refs/remotes/origin/${BASE}`]);
    expect(await git.appliedMergeCommitOnTarget(baseWsId, BASE, 7)).toBe(merged.mergeCommit);
    expect((await gitOut(baseRepo, ['rev-parse', `origin/${BASE}`])).trim()).toBe(merged.mergeCommit);

    // Variable 2: tracking ref present and naming the commit, remote gone. No
    // authority, no answer — the ref is not scanned.
    await runGit(baseRepo, ['remote', 'set-url', 'origin', path.join(root, 'gone.git')]);
    expect(await git.appliedMergeCommitOnTarget(baseWsId, BASE, 7)).toBeNull();
  });

  // The merge commit a later attempt recovers is matched on the number alone, so
  // a request that landed a DIFFERENT change under its own number is not offered
  // another request's commit — and `git log --grep` finding the number in a
  // BODY is not enough either, since the subject check still has to pass.
  it('does not mistake a mention of the number in a merge body for the request\'s own commit', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'bob/first', async (dir) => {
      await fs.writeFile(path.join(dir, 'first.md'), 'first\n');
    });
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    // #1's merge commit, whose BODY mentions #9 — the shape `--grep` matches and
    // the subject check must reject.
    await git.mergeChangeRequest(
      baseWsId, 'bob/first', BASE,
      { subject: mergeCommitSubject('First', 1), body: 'Supersedes the work in (#9)' }, USER,
      { appliedChangeNumber: 1 },
    );

    const emptyDir = path.join(root, 'feat-empty-9');
    await runGit(root, ['clone', '-b', BASE, upstream, emptyDir]);
    await runGit(emptyDir, ['checkout', '-b', 'alice/empty']);
    await runGit(emptyDir, ['push', '-u', 'origin', 'alice/empty']);

    const result = await git.mergeChangeRequest(
      baseWsId, 'alice/empty', BASE, { subject: mergeCommitSubject('Nothing', 9), body: 'x' }, USER,
      { appliedChangeNumber: 9 },
    );
    expect(result.kind).toBe('merged');
    if (result.kind !== 'merged') return;
    expect(result.mergeCommit).toBeNull();
  });

  /**
   * `git commit -m` takes the FIRST PARAGRAPH of the message as the subject, so a
   * blank line inside it pushes `(#N)` into the body — where `%s` never reports
   * it and the applied request's reader cannot find it (cubic P2 on #347).
   * `mergeCommitSubject` flattens the title it builds from; this is the guard
   * against any other caller reintroducing the break.
   */
  it('refuses a subject that is more than one paragraph, before touching the clone', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
      await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
    });
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    await expect(
      git.mergeChangeRequest(
        baseWsId, 'alice/add', BASE, { subject: 'Add feature\n\nand a note (#3)', body: 'x' }, USER,
      ),
    ).rejects.toThrow(/single paragraph/);

    // Nothing was merged or pushed.
    const verify = path.join(root, 'verify-subject');
    await runGit(root, ['clone', '-b', BASE, upstream, verify]);
    await expect(fs.readFile(path.join(verify, 'feature.md'), 'utf8')).rejects.toThrow();
  });

  // A title with a blank line in it reaches here (titles are stored `.trim()`-ed
  // and the tool schema bounds only their length), and the whole read-back of an
  // applied request hangs on the number being ON the subject git reports.
  it('keeps the number on the subject when the title itself spans paragraphs', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
      await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
    });
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const result = await git.mergeChangeRequest(
      baseWsId, 'alice/add', BASE,
      { subject: mergeCommitSubject('Add feature\n\nand a note', 4), body: 'x' }, USER,
      { appliedChangeNumber: 4 },
    );
    expect(result.kind).toBe('merged');
    if (result.kind !== 'merged') return;

    const verify = path.join(root, 'verify-flat');
    await runGit(root, ['clone', '-b', BASE, upstream, verify]);
    expect((await gitOut(verify, ['log', '-1', '--format=%s'])).trim())
      .toBe('Add feature and a note (#4)');
    // Which is what lets the request be recognised as the owner of this commit:
    // the same read that would otherwise refuse it as "not the merge commit of
    // change request #4" and leave the applied request fileless.
    expect(await git.appliedChangeShas(baseWsId, { number: 4, mergeSha: result.sha }))
      .toMatchObject({ baseSha: expect.any(String), headSha: expect.any(String) });
  });

  it('returns the conflicting paths when base and source both changed a file', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'shared.md': 'original\n' });
    // Source edits shared.md one way…
    await pushFeatureBranch(root, upstream, 'alice/edit', async (dir) => {
      await fs.writeFile(path.join(dir, 'shared.md'), 'source version\n');
    });
    // …and BASE advances with a conflicting edit to the same file.
    await pushFeatureBranch(root, upstream, 'tmp-base-advance', async (dir) => {
      await fs.writeFile(path.join(dir, 'shared.md'), 'base advanced\n');
    });
    // Fast-forward BASE to that commit so origin/BASE conflicts with the source.
    const advancer = path.join(root, 'advancer');
    await runGit(root, ['clone', '-b', 'tmp-base-advance', upstream, advancer]);
    await runGit(advancer, ['push', 'origin', 'tmp-base-advance:' + BASE]);

    const dropped: string[] = [];
    const accessControl = {
      invalidate: (ws: string) => dropped.push(ws),
      headMoved: () => undefined,
      filesChanged: () => undefined,
    } as unknown as IAccessControl;
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext(), undefined, accessControl);
    const result = await git.mergeChangeRequest(
      baseWsId, 'alice/edit', BASE, { subject: 'Edit (#2)', body: 'x' }, USER,
    );

    expect(result.kind).toBe('conflicts');
    if (result.kind !== 'conflicts') return;
    expect(result.paths).toContain('shared.md');

    // The base workspace must be left clean (merge aborted) — not stuck mid-merge.
    const status = await gitOut(baseRepo, ['status', '--porcelain=v1']);
    expect(status.trim()).toBe('');
    // The merge's bytes were on disk and came off it unreported: the target's
    // access model is dropped, so none built meanwhile keeps their rules.
    expect(dropped).toEqual([baseWsId]);
  });

  /**
   * `merge_branch` runs this in the TARGET BRANCH'S OWN workspace — the clone
   * the file tools read and write — where the `reset --hard` discards
   * anything unpublished. A change request's merge never had that problem: it
   * runs in a repo-global clone where only a previous attempt can be dirty.
   *
   * The guard has to live inside this method's workspace reservation. Asked by
   * the caller instead, a save landing in the gap between the question and the
   * reset is destroyed silently, and the gap is the whole git round-trip.
   */
  describe('requireCleanTarget', () => {
    it('refuses, touching nothing, when the target workspace holds an unsaved edit', async () => {
      const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
        await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
      });
      const before = (await gitOut(baseRepo, ['rev-parse', 'HEAD'])).trim();
      // A save that has not been shared yet, exactly as a file tool leaves it.
      await fs.writeFile(path.join(baseRepo, 'base.md'), 'edited but not shared\n');

      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
      await expect(
        git.mergeChangeRequest(
          baseWsId, 'alice/add', BASE, { subject: 'Add (#1)', body: 'x' }, USER,
          { requireCleanTarget: true },
        ),
      ).rejects.toMatchObject({ status: 409, payload: { kind: 'merge-target-busy' } });

      // The edit survives and nothing was merged or pushed.
      expect(await fs.readFile(path.join(baseRepo, 'base.md'), 'utf8')).toBe('edited but not shared\n');
      expect((await gitOut(baseRepo, ['rev-parse', 'HEAD'])).trim()).toBe(before);
      const verify = path.join(root, 'verify-dirty');
      await runGit(root, ['clone', '-b', BASE, upstream, verify]);
      await expect(fs.readFile(path.join(verify, 'feature.md'), 'utf8')).rejects.toThrow();
    });

    it('refuses on a commit that was never pushed', async () => {
      const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
        await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
      });
      await fs.writeFile(path.join(baseRepo, 'local.md'), 'committed, never pushed\n');
      await runGit(baseRepo, ['add', '-A']);
      await runGit(baseRepo, ['commit', '-m', 'local only']);

      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
      await expect(
        git.mergeChangeRequest(
          baseWsId, 'alice/add', BASE, { subject: 'Add (#1)', body: 'x' }, USER,
          { requireCleanTarget: true },
        ),
      ).rejects.toMatchObject({ status: 409, payload: { kind: 'merge-target-busy' } });
      expect(await fs.readFile(path.join(baseRepo, 'local.md'), 'utf8')).toBe('committed, never pushed\n');
    });

    it('merges a clean target as usual', async () => {
      const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
        await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
      });
      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
      const result = await git.mergeChangeRequest(
        baseWsId, 'alice/add', BASE, { subject: 'Add (#1)', body: 'x' }, USER,
        { requireCleanTarget: true },
      );
      expect(result.kind).toBe('merged');
    });
  });

  /**
   * The authorization hook. It decides on the tip this merge is BUILT on,
   * inside the same reservation as the fetch — not on a workspace `HEAD` that
   * a failed best-effort pull can have left behind origin, where the roles
   * read are the ones this very merge is about to change.
   */
  describe('authorize', () => {
    it('decides on the freshly fetched target tip, not the clone\'s stale HEAD', async () => {
      const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
        await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
      });
      // BASE moves on origin while this clone stays where it was — the shape a
      // failed post-merge pull leaves behind.
      await pushFeatureBranch(root, upstream, 'tmp-advance', async (dir) => {
        await fs.writeFile(path.join(dir, 'base.md'), 'advanced\n');
      });
      const advancer = path.join(root, 'advancer');
      await runGit(root, ['clone', '-b', 'tmp-advance', upstream, advancer]);
      await runGit(advancer, ['push', 'origin', 'tmp-advance:' + BASE]);
      const staleHead = (await gitOut(baseRepo, ['rev-parse', 'HEAD'])).trim();
      const publishedTip = (await gitOut(advancer, ['rev-parse', 'HEAD'])).trim();
      expect(staleHead).not.toBe(publishedTip);

      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
      const seen: { sha: string; changedPaths: string[] }[] = [];
      const result = await git.mergeChangeRequest(
        baseWsId, 'alice/add', BASE, { subject: 'Add (#1)', body: 'x' }, USER,
        { authorize: async (t) => { seen.push(t); } },
      );

      expect(result.kind).toBe('merged');
      expect(seen).toHaveLength(1);
      expect(seen[0].sha).toBe(publishedTip);
      expect(seen[0].changedPaths).toEqual(['feature.md']);
    });

    it('refuses before anything is committed or pushed when the hook throws', async () => {
      const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
      await pushFeatureBranch(root, upstream, 'alice/add', async (dir) => {
        await fs.writeFile(path.join(dir, 'feature.md'), 'new content\n');
      });
      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
      await expect(
        git.mergeChangeRequest(
          baseWsId, 'alice/add', BASE, { subject: 'Add (#1)', body: 'x' }, USER,
          { authorize: async () => { throw new Error('denied'); } },
        ),
      ).rejects.toThrow('denied');

      const verify = path.join(root, 'verify-denied');
      await runGit(root, ['clone', '-b', BASE, upstream, verify]);
      await expect(fs.readFile(path.join(verify, 'feature.md'), 'utf8')).rejects.toThrow();
    });

    it('reports BOTH sides of a rename, so a deleted roles.yaml is in the decision', async () => {
      // Renaming roles.yaml DELETES roles.yaml. `--name-only` would report only
      // the new name, and the caller would authorize a merge that removes a
      // file it never asked about.
      const { upstream, baseWsId, baseRepo } = await seed(root, {
        'base.md': 'base\n',
        'roles.yaml': 'roles:\n  admin: []\n',
      });
      await pushFeatureBranch(root, upstream, 'alice/rename', async (dir) => {
        await runGit(dir, ['mv', 'roles.yaml', 'people.yaml']);
      });

      const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
      const seen: string[][] = [];
      const result = await git.mergeChangeRequest(
        baseWsId, 'alice/rename', BASE, { subject: 'Rename (#1)', body: 'x' }, USER,
        { authorize: async (t) => { seen.push(t.changedPaths); } },
      );

      expect(result.kind).toBe('merged');
      expect(seen[0]).toContain('roles.yaml');
      expect(seen[0]).toContain('people.yaml');
    });
  });
});

/**
 * A change request's approvals are for one commit of its branch. The caller
 * reads that commit, asks the gate about it, and only then merges, so a push
 * landing in between would be merged on approvals given to the commit before
 * it. `expectedSourceHead` is how the caller says which commit it means.
 */
describe('GitService.mergeChangeRequest: the source commit the caller names', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-merge-cr-head-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  });

  const FEATURE = 'alice/add';
  const featureDir = () => path.join(root, `feat-${FEATURE.replace(/\W/g, '_')}`);
  const tipOf = async (upstream: string, branch: string) =>
    (await gitOut(upstream, ['rev-parse', `refs/heads/${branch}`])).trim();
  /** A second commit on the feature branch, pushed after its head was read. */
  async function pushLater(file: string): Promise<void> {
    await fs.writeFile(path.join(featureDir(), file), 'pushed after the head was read\n');
    await runGit(featureDir(), ['add', '-A']);
    await runGit(featureDir(), ['commit', '-m', `later: ${file}`]);
    await runGit(featureDir(), ['push', 'origin', FEATURE]);
  }

  it('merges that commit when the published source is still at it', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, FEATURE, async (dir) => {
      await fs.writeFile(path.join(dir, 'approved.md'), 'approved\n');
    });
    const readHead = await tipOf(upstream, FEATURE);

    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const result = await git.mergeChangeRequest(
      baseWsId, FEATURE, BASE, { subject: 'Add (#1)', body: 'Merged via Bevel' }, USER,
      { expectedSourceHead: readHead },
    );

    expect(result.kind).toBe('merged');
    const merged = (await gitOut(upstream, ['ls-tree', '-r', '--name-only', BASE])).split('\n');
    expect(merged).toContain('approved.md');
    // The merge commit's second parent is the commit the caller named.
    expect((await gitOut(upstream, ['rev-parse', `${BASE}^2`])).trim()).toBe(readHead);
  });

  it('merges the commit it read, and hands authorize that commit\'s paths, when the source ref moves after the reading', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, FEATURE, async (dir) => {
      await fs.writeFile(path.join(dir, 'approved.md'), 'approved\n');
    });
    const readHead = await tipOf(upstream, FEATURE);
    // A runner like the real one, except that right after the merge has read
    // the source's commit, a later commit is pushed to the source and fetched
    // into this very clone: what a request's detail read does, outside the
    // clone's turn. From then on `origin/<source>` names the later commit.
    const real = new NodeGitRunner();
    let moved = false;
    const racing: IGitRunner = {
      defaultTimeoutMs: real.defaultTimeoutMs,
      credentials: real.credentials,
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        const answer = await real.run(cwd, args, opts as never);
        if (!moved && args[0] === 'rev-parse' && args[1] === `origin/${FEATURE}`) {
          moved = true;
          await pushLater('later.md');
          await runGit(baseRepo, ['fetch', 'origin', `+refs/heads/${FEATURE}:refs/remotes/origin/${FEATURE}`]);
        }
        return answer;
      }) as IGitRunner['run'],
    };
    const git = new GitService(
      stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext(), undefined, null, racing,
    );
    const judged: string[][] = [];

    const result = await git.mergeChangeRequest(
      baseWsId, FEATURE, BASE, { subject: 'Add (#1)', body: 'Merged via Bevel' }, USER,
      { expectedSourceHead: readHead, authorize: async (t) => { judged.push(t.changedPaths); } },
    );

    expect(result.kind).toBe('merged');
    // The ref did move in this clone, to a commit that is not the one read.
    expect(moved).toBe(true);
    expect((await gitOut(baseRepo, ['rev-parse', `origin/${FEATURE}`])).trim()).not.toBe(readHead);
    // What authorize judged and what landed are the commit that was read.
    expect(judged).toEqual([['approved.md']]);
    expect((await gitOut(upstream, ['rev-parse', `${BASE}^2`])).trim()).toBe(readHead);
    expect((await gitOut(upstream, ['ls-tree', '-r', '--name-only', BASE])).split('\n')).not.toContain('later.md');
  });

  it('refuses, with nothing merged or pushed and the clone clean on the target, when the source was pushed to after its head was read', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, FEATURE, async (dir) => {
      await fs.writeFile(path.join(dir, 'approved.md'), 'approved\n');
    });
    const readHead = await tipOf(upstream, FEATURE);
    await pushLater('unapproved.md');
    const targetBefore = await tipOf(upstream, BASE);
    const cloneBefore = (await gitOut(baseRepo, ['rev-parse', 'HEAD'])).trim();

    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    await expect(
      git.mergeChangeRequest(
        baseWsId, FEATURE, BASE, { subject: 'Add (#1)', body: 'Merged via Bevel' }, USER,
        { expectedSourceHead: readHead },
      ),
    ).rejects.toMatchObject({ status: 409, payload: { kind: 'source-head-moved' } });

    expect(await tipOf(upstream, BASE)).toBe(targetBefore);
    expect((await gitOut(baseRepo, ['rev-parse', 'HEAD'])).trim()).toBe(cloneBefore);
    expect(await gitOut(baseRepo, ['status', '--porcelain'])).toBe('');
  });

  it('leaves no unpushed merge in the clone when the source moves while a rejected push is retried', async () => {
    const { upstream, seedDir, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, FEATURE, async (dir) => {
      await fs.writeFile(path.join(dir, 'approved.md'), 'approved\n');
    });
    const readHead = await tipOf(upstream, FEATURE);
    // A runner like the real one, except that just before the first push a
    // teammate's commit lands on the target (so that push is rejected and the
    // merge is tried again) and a later commit lands on the source.
    const real = new NodeGitRunner();
    let pushes = 0;
    const racing: IGitRunner = {
      defaultTimeoutMs: real.defaultTimeoutMs,
      credentials: real.credentials,
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'push' && pushes++ === 0) {
          await fs.writeFile(path.join(seedDir, 'teammate.md'), 'meanwhile\n');
          await runGit(seedDir, ['add', '-A']);
          await runGit(seedDir, ['commit', '-m', 'teammate']);
          await runGit(seedDir, ['push', 'origin', BASE]);
          await pushLater('unapproved.md');
        }
        return real.run(cwd, args, opts as never);
      }) as IGitRunner['run'],
    };
    const git = new GitService(
      stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext(), undefined, null, racing,
    );

    await expect(
      git.mergeChangeRequest(
        baseWsId, FEATURE, BASE, { subject: 'Add (#1)', body: 'Merged via Bevel' }, USER,
        { expectedSourceHead: readHead },
      ),
    ).rejects.toMatchObject({ payload: { kind: 'source-head-moved' } });

    // The first attempt committed a merge and its push was rejected. The
    // refusal on the second attempt must not leave that commit in the clone.
    expect(pushes).toBe(1);
    const published = await tipOf(upstream, BASE);
    expect((await gitOut(baseRepo, ['rev-parse', 'HEAD'])).trim()).toBe(published);
    expect(await gitOut(baseRepo, ['status', '--porcelain'])).toBe('');
    expect((await gitOut(upstream, ['ls-tree', '-r', '--name-only', BASE])).split('\n')).not.toContain('approved.md');
  });

  it('merges the later commit once the caller names it', async () => {
    const { upstream, baseWsId, baseRepo } = await seed(root, { 'base.md': 'base\n' });
    await pushFeatureBranch(root, upstream, FEATURE, async (dir) => {
      await fs.writeFile(path.join(dir, 'approved.md'), 'approved\n');
    });
    const firstHead = await tipOf(upstream, FEATURE);
    await pushLater('second.md');
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    const merge = (head: string) =>
      git.mergeChangeRequest(
        baseWsId, FEATURE, BASE, { subject: 'Add (#1)', body: 'Merged via Bevel' }, USER,
        { expectedSourceHead: head },
      );
    await expect(merge(firstHead)).rejects.toMatchObject({ payload: { kind: 'source-head-moved' } });

    const result = await merge(await tipOf(upstream, FEATURE));

    expect(result.kind).toBe('merged');
    const merged = (await gitOut(upstream, ['ls-tree', '-r', '--name-only', BASE])).split('\n');
    expect(merged).toEqual(expect.arrayContaining(['approved.md', 'second.md']));
  });

  it('bumps a changed skill in the merge commit when the target is the default branch only', async () => {
    const skill = (v: string) => `---\nname: rfi\ndescription: RFI.\nmetadata:\n  version: ${v}\n  author: Jane Doe\n---\n`;
    const rfi = 'Skills/Sales/rfi/SKILL.md';
    const { upstream, baseWsId, baseRepo } = await seed(root, { [rfi]: skill('1.0.0') });
    for (const name of ['alice/edit', 'alice/bumped']) {
      await pushFeatureBranch(root, upstream, name, async (dir) => {
        await fs.writeFile(path.join(dir, `Skills/Sales/rfi/${name.slice(6)}.md`), `${name}\n`);
        if (name === 'alice/bumped') await fs.writeFile(path.join(dir, rfi), skill('1.1.0'));
      });
    }
    const asDefault = testKbContext({ branchModel: { defaultBranch: BASE, protectedBranches: [BASE] } });
    const shown = async () => gitOut(baseRepo, ['show', `origin/${BASE}:${rfi}`]);

    const other = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), testKbContext());
    await other.mergeChangeRequest(baseWsId, 'alice/edit', BASE, { subject: 'Edit (#1)', body: 'x' }, USER);
    expect(await shown()).toBe(skill('1.0.0'));

    await runGit(baseRepo, ['push', '-f', 'origin', `HEAD~1:refs/heads/${BASE}`]);
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), asDefault);
    // A change that has its own bump keeps it.
    await git.mergeChangeRequest(baseWsId, 'alice/bumped', BASE, { subject: 'Bump (#2)', body: 'x' }, USER);
    expect(await shown()).toBe(skill('1.1.0'));
    const edit = await git.mergeChangeRequest(baseWsId, 'alice/edit', BASE, { subject: 'Edit (#1)', body: 'x' }, USER);
    expect(edit.kind).toBe('merged');
    expect(await shown()).toBe(skill('1.1.1'));
  });

  // Symbolic links need a privilege on Windows that a test runner does not have.
  it.skipIf(process.platform === 'win32')('never writes a bump through a link, out of the checkout', async () => {
    const skill = (v: string) => `---\nname: rfi\ndescription: RFI.\nmetadata:\n  version: ${v}\n---\n`;
    const rfi = 'Skills/Sales/rfi/SKILL.md';
    const outside = path.join(root, 'outside.md');
    await fs.writeFile(outside, skill('1.0.0'));
    const { upstream, baseWsId, baseRepo } = await seed(root, { [rfi]: skill('1.0.0') });
    await pushFeatureBranch(root, upstream, 'alice/link', async (dir) => {
      await runGit(dir, ['config', 'core.symlinks', 'true']);
      await fs.rm(path.join(dir, rfi));
      await fs.symlink(outside, path.join(dir, rfi));
    });
    const asDefault = testKbContext({ branchModel: { defaultBranch: BASE, protectedBranches: [BASE] } });
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), asDefault);

    const result = await git.mergeChangeRequest(baseWsId, 'alice/link', BASE, { subject: 'Link (#1)', body: 'x' }, USER);

    expect(result.kind).toBe('merged');
    // The link itself is what the merge lands, unchanged: no bump was written
    // through it, so the file outside the checkout is untouched.
    expect((await gitOut(baseRepo, ['ls-tree', `origin/${BASE}`, '--', rfi])).trim()).toMatch(/^120000 /);
    await expect(fs.readFile(outside, 'utf8')).resolves.toBe(skill('1.0.0'));
  });

  it('leaves the checkout clean when a bump cannot be staged, restoring the files it wrote', async () => {
    const skill = (v: string) => `---\nname: rfi\ndescription: RFI.\nmetadata:\n  version: ${v}\n---\n`;
    const a = 'Skills/A/rfi/SKILL.md';
    const b = 'Skills/B/rfi/SKILL.md';
    const { upstream, baseWsId, baseRepo } = await seed(root, { [a]: skill('1.0.0'), [b]: skill('1.0.0') });
    await pushFeatureBranch(root, upstream, 'alice/two', async (dir) => {
      await fs.writeFile(path.join(dir, 'Skills/A/rfi/note.md'), 'a\n');
      await fs.writeFile(path.join(dir, 'Skills/B/rfi/note.md'), 'b\n');
    });
    // The staging of the bumps fails, as an index lock would: the writes that
    // already happened must be undone, not left dirty in the checkout.
    const real = new NodeGitRunner();
    const failing: IGitRunner = {
      defaultTimeoutMs: real.defaultTimeoutMs,
      credentials: real.credentials,
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'add' && args.slice(1).some((arg) => arg.includes('SKILL.md'))) {
          throw new Error('fatal: Unable to create index.lock: File exists');
        }
        return real.run(cwd, args, opts as never);
      }) as IGitRunner['run'],
    };
    const asDefault = testKbContext({ branchModel: { defaultBranch: BASE, protectedBranches: [BASE] } });
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), asDefault, undefined, null, failing);

    const result = await git.mergeChangeRequest(baseWsId, 'alice/two', BASE, { subject: 'Two (#1)', body: 'x' }, USER);

    expect(result.kind).toBe('merged');
    // The merge lands without the bumps and the checkout is left clean.
    const status = await gitOut(baseRepo, ['status', '--porcelain=v1']);
    expect(status.trim()).toBe('');
    const shown = async (p: string) => gitOut(baseRepo, ['show', `origin/${BASE}:${p}`]);
    expect(await shown(a)).toBe(skill('1.0.0'));
    expect(await shown(b)).toBe(skill('1.0.0'));
  });

  it('lands without a bump, logged, when reading the tip version fails for a reason other than absence', async () => {
    const skill = (v: string) => `---\nname: rfi\ndescription: RFI.\nmetadata:\n  version: ${v}\n---\n`;
    const rfi = 'Skills/Sales/rfi/SKILL.md';
    const { upstream, baseWsId, baseRepo } = await seed(root, { [rfi]: skill('1.0.0') });
    await pushFeatureBranch(root, upstream, 'alice/edit', async (dir) => {
      await fs.writeFile(path.join(dir, 'Skills/Sales/rfi/note.md'), 'note\n');
    });
    // Not an absence: a repository failure while reading the tip's version.
    const real = new NodeGitRunner();
    const failing: IGitRunner = {
      defaultTimeoutMs: real.defaultTimeoutMs,
      credentials: real.credentials,
      run: (async (cwd: string, args: string[], opts?: unknown) => {
        if (args[0] === 'show' && args[1] === `HEAD:${rfi}`) throw new Error('fatal: bad object');
        return real.run(cwd, args, opts as never);
      }) as IGitRunner['run'],
    };
    const warnings: string[] = [];
    const sink: ILogger = {
      debug: () => undefined,
      info: () => undefined,
      warn: (message, fields) => warnings.push(`${message} ${JSON.stringify(fields)}`),
      error: () => undefined,
      child: () => sink,
    };
    const asDefault = testKbContext({ branchModel: { defaultBranch: BASE, protectedBranches: [BASE] } });
    const git = new GitService(stubWorkspaceService(baseWsId, baseRepo), new VersionControlHooks(), asDefault, undefined, null, failing);
    const previous = setLogger(sink);
    try {
      const result = await git.mergeChangeRequest(baseWsId, 'alice/edit', BASE, { subject: 'Edit (#1)', body: 'x' }, USER);
      expect(result.kind).toBe('merged');
    } finally {
      setLogger(previous);
    }
    expect(warnings.some((w) => w.includes('merge version bump skipped') && w.includes('bad object'))).toBe(true);
    expect(await gitOut(baseRepo, ['show', `origin/${BASE}:${rfi}`])).toBe(skill('1.0.0'));
  });
});
