import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import type { WorkspaceService } from '../../../workspace/index.js';
import { VersionControlHooks } from '../../version-control-hooks.js';
import { GitService } from '../git.service.js';
import type { IGitRunner } from '../../../../shared/git.contract.js';
import { NodeGitRunner } from '../node-git-runner.js';

/**
 * Since where on the first-parent chain a file has, without a break, held
 * what a predicate asks of its content: what settles which of two people's
 * personal tools keeps a secret namespace both claim (the tool-manual
 * catalog's `setHistory`), dating the claim rather than the file. Against a
 * real repository, because the answer is git's.
 */

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';
/** Holds whenever the file is there: dates the file itself. */
const present = () => true;

describe('GitService.heldSince', () => {
  let root: string;
  let repo: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'git-first-added-'));
    repo = join(root, 'ws', KB_DIR);
    await mkdir(repo, { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const git = (args: string[], date: number) =>
    execFileAsync('git', args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@x.com',
        GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@x.com',
        GIT_AUTHOR_DATE: `@${date} +0000`, GIT_COMMITTER_DATE: `@${date} +0000`,
      },
    });

  // The latest add, not the first: a tool deleted and written again must not
  // reclaim a namespace someone else's tool took in between.
  test('with a predicate any version holds, answers the add that began the file as it is now, not a later edit; null for a file never committed', async () => {
    await git(['init', '-b', 'main'], 1);
    await writeFile(join(repo, 'a.tool'), 'one\n');
    await git(['add', '.'], 1);
    await git(['commit', '-m', 'add'], 1_000);
    await writeFile(join(repo, 'a.tool'), 'two\n');
    await git(['commit', '-am', 'edit'], 2_000);
    const g = new GitService(
      { getWorkspacePath: async () => join(root, 'ws') } as unknown as WorkspaceService,
      new VersionControlHooks(),
      testKbContext({ kbDirName: KB_DIR }),
    );
    expect(await g.heldSince('ws', 'a.tool', present)).toBe(1);

    await git(['rm', '-q', 'a.tool'], 3_000);
    await git(['commit', '-m', 'remove'], 3_000);
    await writeFile(join(repo, 'a.tool'), 'three\n');
    await git(['add', '.'], 4_000);
    await git(['commit', '-m', 're-add'], 4_000);
    await writeFile(join(repo, 'b.tool'), 'uncommitted\n');

    expect(await g.heldSince('ws', 'a.tool', present)).toBe(4);
    expect(await g.heldSince('ws', 'b.tool', present)).toBeNull();
    // A literal path, not a glob: `*.tool` names no committed file.
    expect(await g.heldSince('ws', '*.tool', present)).toBeNull();

    // Added on a draft at 5_000, merged (`--no-ff`, as the platform merges) at
    // 7_000: it reached the branch at the merge, after main's own 6_000 add.
    await git(['checkout', '-q', '-b', 'draft'], 5_000);
    await writeFile(join(repo, 'c.tool'), 'draft\n');
    await git(['add', 'c.tool'], 5_000);
    await git(['commit', '-m', 'draft add'], 5_000);
    await git(['checkout', '-q', 'main'], 6_000);
    await writeFile(join(repo, 'd.tool'), 'main\n');
    await git(['add', 'd.tool'], 6_000);
    await git(['commit', '-m', 'main add'], 6_000);
    await git(['merge', '--no-ff', '-m', 'merge draft', 'draft'], 7_000);
    expect(await g.heldSince('ws', 'c.tool', present)).toBe(6);
    expect(await g.heldSince('ws', 'd.tool', present)).toBe(5);

    // Two adds in the same second, then one under a clock that went back:
    // each keeps its commit's place, which a commit date could not say.
    for (const [name, date] of [['e.tool', 9_000], ['f.tool', 9_000], ['g.tool', 10]] as const) {
      await writeFile(join(repo, name), 'later\n');
      await git(['add', name], date);
      await git(['commit', '-m', `add ${name}`], date);
    }
    expect(await g.heldSince('ws', 'e.tool', present)).toBe(7);
    expect(await g.heldSince('ws', 'f.tool', present)).toBe(8);
    expect(await g.heldSince('ws', 'g.tool', present)).toBe(9);
  });

  // The claim, not the file: an old file that took the claim on in a later
  // edit counts from that edit, and one that dropped it and took it back
  // starts over, so it cannot reclaim what someone else took in between.
  test('dates the version from which every later one holds, not the file', async () => {
    await git(['init', '-b', 'main'], 1);
    const g = new GitService(
      { getWorkspacePath: async () => join(root, 'ws') } as unknown as WorkspaceService,
      new VersionControlHooks(),
      testKbContext({ kbDirName: KB_DIR }),
    );
    const claims = (c: string) => c.includes('qa_zen');
    const commit = async (body: string) => {
      await writeFile(join(repo, 'mcp.json'), body);
      await git(['add', 'mcp.json'], 1);
      await git(['commit', '-m', body], 1);
    };
    await commit('other\n'); // 1: the file, without the claim
    expect(await g.heldSince('ws', 'mcp.json', claims)).toBeNull();
    await commit('other qa_zen\n'); // 2: the claim
    await commit('other qa_zen edited\n'); // 3: still the claim
    expect(await g.heldSince('ws', 'mcp.json', claims)).toBe(2);
    await commit('other\n'); // 4: dropped
    await commit('other qa_zen back\n'); // 5: taken back
    expect(await g.heldSince('ws', 'mcp.json', claims)).toBe(5);
    // Written but not committed: the branch's version is what counts.
    await writeFile(join(repo, 'mcp.json'), 'other\n');
    expect(await g.heldSince('ws', 'mcp.json', claims)).toBe(5);
  });

  // Absence is the tree's answer, not the object store's: a deletion ends the
  // claim, but a version whose blob is gone is a history that cannot be read,
  // and the catalog leaves both clashing tools out on that throw rather than
  // picking a winner from half a history.
  test('a deletion ends the run; a version whose blob cannot be read throws instead of ending it', async () => {
    await git(['init', '-b', 'main'], 1);
    const g = new GitService(
      { getWorkspacePath: async () => join(root, 'ws') } as unknown as WorkspaceService,
      new VersionControlHooks(),
      testKbContext({ kbDirName: KB_DIR }),
    );
    const claims = (c: string) => c.includes('qa_zen');
    const commit = async (body: string) => {
      await writeFile(join(repo, 'mcp.json'), body);
      await git(['add', 'mcp.json'], 1);
      await git(['commit', '-m', 'edit'], 1);
    };
    await commit('qa_zen old\n'); // 1: the claim, its blob about to be lost
    await commit('qa_zen kept\n'); // 2
    await commit('qa_zen newest\n'); // 3
    expect(await g.heldSince('ws', 'mcp.json', claims)).toBe(1);

    const { stdout: lost } = await git(['rev-parse', 'HEAD~2:mcp.json'], 1);
    const id = lost.trim();
    await rm(join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2)));
    await expect(g.heldSince('ws', 'mcp.json', claims)).rejects.toThrow(/cannot be read/);

    // Deleted on the branch: nothing claims, and the lost blob behind the
    // deletion is never asked for.
    await git(['rm', '-q', 'mcp.json'], 1);
    await git(['commit', '-m', 'remove'], 1);
    expect(await g.heldSince('ws', 'mcp.json', claims)).toBeNull();
    // Written again: the run starts at the re-add, behind it a deletion.
    await commit('qa_zen again\n'); // 5
    expect(await g.heldSince('ws', 'mcp.json', claims)).toBe(5);
  });

  // A file edited for years is read in one batch, not one `git show` per
  // version: the catalog asks this on every scan while a clash stands.
  test('reads every version in a fixed number of git calls, however long the history; a multi-byte version keeps the rest aligned', async () => {
    await git(['init', '-b', 'main'], 1);
    const inner = new NodeGitRunner();
    let calls = 0;
    const counting = {
      defaultTimeoutMs: inner.defaultTimeoutMs,
      credentials: inner.credentials,
      run: (cwd: string, args: string[], opts?: object) => {
        calls++;
        return inner.run(cwd, args, opts as never);
      },
    } as unknown as IGitRunner;
    const g = new GitService(
      { getWorkspacePath: async () => join(root, 'ws') } as unknown as WorkspaceService,
      new VersionControlHooks(),
      testKbContext({ kbDirName: KB_DIR }),
      undefined,
      null,
      counting,
    );
    const claims = (c: string) => c.includes('qa_zen');
    const commit = async (body: string) => {
      await writeFile(join(repo, 'mcp.json'), body);
      await git(['add', 'mcp.json'], 1);
      await git(['commit', '-m', 'edit'], 1);
    };
    await commit('other\n'); // 1: without the claim
    await commit('qa_zen é ✓\n'); // 2: the claim, multi-byte
    for (let i = 0; i < 12; i++) await commit(`qa_zen edit ${i} ✓\n`); // 3..14
    calls = 0;
    expect(await g.heldSince('ws', 'mcp.json', claims)).toBe(2);
    const forFourteen = calls;
    for (let i = 0; i < 12; i++) await commit(`qa_zen more ${i}\n`);
    calls = 0;
    expect(await g.heldSince('ws', 'mcp.json', claims)).toBe(2);
    expect(calls).toBe(forFourteen);
    expect(calls).toBeLessThanOrEqual(4);
  });

  // The platform's own move of a file (a personal plugin's folder, at an
  // upgrade) is one commit that takes the content away at the old path and
  // puts it at the new one. Dated from that commit, every claim moved in it
  // would be equally new, and the earlier one would lose what it held.
  test('goes on at a path in movedFrom when the commit that put the file here took the same content away there, and only then', async () => {
    await git(['init', '-b', 'main'], 1);
    const g = new GitService(
      { getWorkspacePath: async () => join(root, 'ws') } as unknown as WorkspaceService,
      new VersionControlHooks(),
      testKbContext({ kbDirName: KB_DIR }),
    );
    const claims = (c: string) => c.includes('qa_zen');
    const put = async (rel: string, text: string) => {
      await mkdir(join(repo, rel, '..'), { recursive: true });
      await writeFile(join(repo, rel), text);
      await git(['add', '--', rel], 1);
    };
    const commit = (subject: string) => git(['commit', '-q', '-m', subject], 1);
    const move = async (from: string, to: string) => {
      await mkdir(join(repo, to, '..'), { recursive: true });
      await git(['mv', '--', from, to], 1);
    };

    await put('old/a.tool', 'qa_zen a\n');
    await commit('a'); // 1
    await put('old/b.tool', 'other\n');
    await commit('b, without the claim'); // 2
    await put('old/b.tool', 'qa_zen b\n');
    await commit('b takes the claim'); // 3
    await put('old/ü.tool', 'qa_zen ü\n');
    await commit('a name git would quote'); // 4
    await move('old/a.tool', 'new/a.tool');
    await move('old/b.tool', 'new/b.tool');
    await move('old/ü.tool', 'new/ü.tool');
    await commit('the move'); // 5

    // Not told of a move: the file is as old as its path.
    expect(await g.heldSince('ws', 'new/a.tool', claims)).toBe(5);
    expect(await g.heldSince('ws', 'new/a.tool', claims, ['old/a.tool'])).toBe(1);
    // The claim is still what is dated, on the old path too.
    expect(await g.heldSince('ws', 'new/b.tool', claims, ['never/b.tool', 'old/b.tool'])).toBe(3);
    expect(await g.heldSince('ws', 'new/ü.tool', claims, ['old/ü.tool'])).toBe(4);
    // Another file's old path, taken away in the same commit with other content.
    expect(await g.heldSince('ws', 'new/a.tool', claims, ['old/b.tool'])).toBe(5);

    // An edit after the move changes nothing about where the run began.
    await put('new/a.tool', 'qa_zen a, edited\n');
    await commit('edit after the move'); // 6
    expect(await g.heldSince('ws', 'new/a.tool', claims, ['old/a.tool'])).toBe(1);

    // Copied: the old path was not taken away, so nothing moved.
    await put('old/c.tool', 'qa_zen c\n');
    await commit('c'); // 7
    await put('new/c.tool', 'qa_zen c\n');
    await commit('a copy of c'); // 8
    expect(await g.heldSince('ws', 'new/c.tool', claims, ['old/c.tool'])).toBe(8);

    // Taken away in one commit and written in the next: not that very commit.
    await git(['rm', '-q', '--', 'old/c.tool'], 1);
    await commit('c removed'); // 9
    await put('new/c2.tool', 'qa_zen c\n');
    await commit('c written again elsewhere'); // 10
    expect(await g.heldSince('ws', 'new/c2.tool', claims, ['old/c.tool'])).toBe(10);

    // Moved and changed in one commit: not the same content.
    await put('old/d.tool', 'qa_zen d\n');
    await commit('d'); // 11
    await move('old/d.tool', 'new/d.tool');
    await put('new/d.tool', 'qa_zen d, changed\n');
    await commit('d moved and changed'); // 12
    expect(await g.heldSince('ws', 'new/d.tool', claims, ['old/d.tool'])).toBe(12);

    // Two paths that fit: which one it came from is not known, so neither.
    await put('old/e1.tool', 'qa_zen e\n');
    await commit('e1'); // 13
    await put('old/e2.tool', 'qa_zen e\n');
    await commit('e2'); // 14
    await move('old/e1.tool', 'new/e.tool');
    await git(['rm', '-q', '--', 'old/e2.tool'], 1);
    await commit('one moved, one removed'); // 15
    expect(await g.heldSince('ws', 'new/e.tool', claims, ['old/e1.tool', 'old/e2.tool'])).toBe(15);
    expect(await g.heldSince('ws', 'new/e.tool', claims, ['old/e1.tool'])).toBe(13);

    // Removed at the new path and written again: the run starts there, and no
    // move is looked for behind a version that was missing.
    await git(['rm', '-q', '--', 'new/b.tool'], 1);
    await commit('b removed'); // 16
    await put('new/b.tool', 'qa_zen b\n');
    await commit('b written again'); // 17
    expect(await g.heldSince('ws', 'new/b.tool', claims, ['old/b.tool'])).toBe(17);

    // A move made on a draft reaches the branch with the draft's merge: the
    // merge is the commit that took the content away at the old path.
    await put('old/m.tool', 'qa_zen m\n');
    await commit('m'); // 18
    await git(['checkout', '-q', '-b', 'draft'], 1);
    await move('old/m.tool', 'new/m.tool');
    await commit('m moved on a draft');
    await git(['checkout', '-q', 'main'], 1);
    await put('filler.md', 'main goes on\n');
    await commit('main goes on'); // 19
    await git(['merge', '-q', '--no-ff', '-m', 'merge draft', 'draft'], 1); // 20
    expect(await g.heldSince('ws', 'new/m.tool', claims)).toBe(20);
    expect(await g.heldSince('ws', 'new/m.tool', claims, ['old/m.tool'])).toBe(18);
  });
});
