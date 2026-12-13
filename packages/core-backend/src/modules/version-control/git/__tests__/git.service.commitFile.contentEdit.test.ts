import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testKbContext } from '../../../../__tests__/kb-context.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { WorkspaceService } from '../../../workspace/index.js';
import { VersionControlHooks } from '../../version-control-hooks.js';
import { GitService } from '../git.service.js';
import { gitOut, runGit } from './git-test-helpers.js';

/**
 * `GitService.commitFile` says what kind of change it committed
 * (`CommitAttribution.contentEdit`): an edit of a file that was already there,
 * and whether the file's leading `---` block changed with it. The events that
 * announce the commit are marked from it, so that an open file explorer does
 * not ask for the whole tree after a save that cannot have changed it.
 */

const USER = { id: 'u-alice', name: 'Alice', email: 'alice@bevel.software' };
const WS = 'ws-content-edit';

const PAGE = '---\nread: [Sales]\n---\n\n# Name\nA page\n';

describe('GitService.commitFile — what kind of change it was', () => {
  let root: string;
  let repo: string;
  let svc: GitService;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-git-contentedit-'));
    const workspaceDir = path.join(root, WS);
    repo = path.join(workspaceDir, 'knowledge-base');
    await fs.mkdir(repo, { recursive: true });
    await runGit(repo, ['init', '-b', 'feature-test']);
    await runGit(repo, ['config', 'user.email', 'test@bevel.local']);
    await runGit(repo, ['config', 'user.name', 'Test Runner']);
    await runGit(repo, ['config', 'core.autocrlf', 'false']);
    await fs.writeFile(path.join(repo, 'page.md'), PAGE);
    await fs.writeFile(path.join(repo, 'plain.md'), '# Name\nNo frontmatter\n');
    await fs.writeFile(path.join(repo, 'data.csv'), 'a,b\n1,2\n');
    await fs.writeFile(path.join(repo, 'notes.txt'), '---\nread: [Sales]\n---\nA note\n');
    await runGit(repo, ['add', '-A']);
    await runGit(repo, ['commit', '-m', 'seed']);
    svc = new GitService(
      { getWorkspacePath: async () => workspaceDir } as unknown as WorkspaceService,
      new VersionControlHooks(),
      testKbContext(),
    );
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const commit = (file: string) => svc.commitFile(WS, USER, file, undefined, true);

  it('an edit of the body of an existing page is a content edit that left its frontmatter alone', async () => {
    await fs.writeFile(path.join(repo, 'page.md'), `${PAGE}\n# Log\n- a line\n`);
    expect((await commit('page.md'))?.contentEdit).toEqual({ frontmatterChanged: false });
  });

  it('an edit of an existing page without frontmatter is one too', async () => {
    await fs.writeFile(path.join(repo, 'plain.md'), '# Name\nNo frontmatter\n\nMore.\n');
    expect((await commit('plain.md'))?.contentEdit).toEqual({ frontmatterChanged: false });
  });

  it('an edit of the body of a file of another kind is a content edit that left its frontmatter alone', async () => {
    await fs.writeFile(path.join(repo, 'data.csv'), 'a,b\n1,2\n3,4\n');
    expect((await commit('data.csv'))?.contentEdit).toEqual({ frontmatterChanged: false });
    await fs.writeFile(path.join(repo, 'notes.txt'), '---\nread: [Sales]\n---\nA note, longer\n');
    expect((await commit('notes.txt'))?.contentEdit).toEqual({ frontmatterChanged: false });
  });

  // Access is not in a file's content: a `---` block that changes, appears or goes is an edit like any other.
  it('an edit that changes, adds or removes the `---` block is a content edit like any other', async () => {
    await fs.writeFile(path.join(repo, 'notes.txt'), '---\nread: [Finance]\n---\nA note\n');
    expect((await commit('notes.txt'))?.contentEdit).toEqual({ frontmatterChanged: false });
    await fs.writeFile(path.join(repo, 'data.csv'), '---\nread: [Everyone]\n---\na,b\n');
    expect((await commit('data.csv'))?.contentEdit).toEqual({ frontmatterChanged: false });
    await fs.writeFile(path.join(repo, 'page.md'), '# Name\nA page\n');
    expect((await commit('page.md'))?.contentEdit).toEqual({ frontmatterChanged: false });
  });

  it('a new file is not a content edit', async () => {
    await fs.writeFile(path.join(repo, 'new.md'), '# Name\nNew\n');
    const change = await commit('new.md');
    expect(change?.sha).toBeTruthy();
    expect(change?.contentEdit).toBeUndefined();
  });

  it('a new file in a new folder is not a content edit', async () => {
    await fs.mkdir(path.join(repo, 'Folder'));
    await fs.writeFile(path.join(repo, 'Folder', 'new.md'), '# Name\nNew\n');
    expect((await commit('Folder/new.md'))?.contentEdit).toBeUndefined();
  });

  // The workspace is shared: an entry something else left staged is not this save's.
  it('commits only its own path, leaving an entry staged by something else staged and out of the commit', async () => {
    await fs.writeFile(path.join(repo, 'data.csv'), 'a,b\n1,2\n5,6\n');
    await runGit(repo, ['add', '--', 'data.csv']);
    await fs.writeFile(path.join(repo, 'page.md'), `${PAGE}\n# Log\n- a line\n`);
    expect((await commit('page.md'))?.contentEdit).toEqual({ frontmatterChanged: false });
    expect(await gitOut(repo, ['show', '--name-only', '--pretty=format:', 'HEAD'])).toBe('page.md');
    expect(await gitOut(repo, ['diff', '--cached', '--name-only'])).toBe('data.csv');
  });

  it('a deleted file is not a content edit', async () => {
    await fs.rm(path.join(repo, 'plain.md'));
    const change = await commit('plain.md');
    expect(change?.sha).toBeTruthy();
    expect(change?.contentEdit).toBeUndefined();
  });
});
