import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { realDisk } from '../../../__tests__/real-disk.js';
import { NodeGitRunner } from '../../version-control/index.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { GitDraftStore, GitStoreObjects, type WorkspaceService } from '../../workspace/index.js';
import { refAtCommit } from '../access-control.service.js';
import { rolesGroupsOf } from '../../../__tests__/roles-groups.js';
import type { IRolesGroupsSource } from '../../roles-groups/index.js';
import { AccessControlService } from '../access-control.service.js';

/**
 * The access check of a draft with no checkout: every answer is the one the
 * draft's checkout gives, and none makes the checkout. The draft's rules
 * differ from the default branch's both ways, so an answer read from the
 * default branch (the shared repository's `HEAD`) is caught. Real git.
 */

const execFileAsync = promisify(execFile);
const KB = { kbDirName: 'knowledge-base', defaultBranch: 'main' };
const DRAFT = 'ann/draft';
const WS = encodeURIComponent(DRAFT);
const USERS = ['admin@x.io', 'mem@x.io', 'out@x.io'];

async function git(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' };
  return (await execFileAsync('git', args, { cwd, env })).stdout.toString();
}

/** The deployment's roles and groups: the same for the default branch and for the draft. */
const seededRoles = rolesGroupsOf({ roles: { Admin: ['admin@x.io'], Member: ['mem@x.io'] }, groups: { Outside: ['out@x.io'] } });
const ROLES_SOURCE: IRolesGroupsSource = { current: async () => (await seededRoles).current() };

/** The default branch: `Hidden/` is the admins', `Open/Doc.md` everyone's. */
const MAIN: Record<string, string> = {
  'access.md': '---\nread:\n  - everyone\nwrite:\n  - Admin\n  - Member\n---\n',
  'Hidden/access.md': '---\nread:\n  - deny everyone\n  - Admin\nwrite:\n  - Admin\n---\n',
  'Hidden/Plan.md': '# plan\n',
  'Open/Doc.md': '# doc\n',
  'Team/access.md': '---\nread:\n  - Member\n  - deny everyone\n---\n',
  'Team/Notes.md': '# notes\n',
  'Plugins/Demo/plugin.json': '{ "name": "Demo" }\n',
  'Plugins/Demo/access.md': '---\nread:\n  - Member\n  - deny everyone\n---\n',
  'Plugins/Demo/skills/s/SKILL.md': '# skill\n',
};

/** The draft: `Hidden/` opened to everyone, `Open/Doc.md` closed to all but the admins, `Team/` opened to a group. */
const DRAFT_CHANGES: Record<string, string> = {
  'Hidden/access.md': '---\nread:\n  - everyone\nwrite:\n  - everyone\n---\n',
  'Open/Doc.md': '---\nread:\n  - deny everyone\n  - Admin\nwrite:\n  - deny everyone\n  - Admin\n---\n# doc\n',
  'Team/access.md': '---\nread:\n  - Member\n  - Outside\n  - deny everyone\n---\n',
  'Draft/New.md': '# new\n',
};

const PATHS = ['Hidden/Plan.md', 'Hidden/access.md', 'Open/Doc.md', 'Team/Notes.md', 'Draft/New.md', 'Plugins/Demo/skills/s/SKILL.md', 'Nope.md', 'Hidden', 'Team'];

let root: string;
let upstream: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const [k, v] of Object.entries({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' })) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function writeAll(dir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), text);
  }
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'acl-store-reads-'));
  upstream = path.join(root, 'upstream.git');
  await git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  const seed = path.join(root, 'seed');
  await fs.mkdir(seed);
  await git(seed, ['init', '-q', '-b', 'main']);
  await writeAll(seed, MAIN);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'main']);
  await git(seed, ['checkout', '-q', '-b', DRAFT]);
  await writeAll(seed, DRAFT_CHANGES);
  await git(seed, ['add', '-A']);
  await git(seed, ['commit', '-qm', 'draft']);
  await git(seed, ['remote', 'add', 'origin', upstream]);
  await git(seed, ['push', '-q', 'origin', 'main', DRAFT]);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function workspaces(): WorkspaceService {
  const ws = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
  ws.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(new NodeGitRunner(), path.join(root, 'workspaces.repository', 'knowledge-base.git')));
  return ws;
}

function accessOf(ws: WorkspaceService): AccessControlService {
  const svc = new AccessControlService(ws, KB.kbDirName, realDisk(), ROLES_SOURCE, [], new NodeGitRunner());
  svc.readCheckoutlessFromStore();
  return svc;
}

const checkoutDir = () => path.join(root, 'workspaces', WS, KB.kbDirName);
const exists = (p: string) => fs.access(p).then(() => true, () => false);

/** Every answer the access check gives about the draft, as one comparable value. */
async function answers(svc: AccessControlService): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const user of USERS) {
    out[`${user} read`] = Object.fromEntries(await svc.canReadBatch(WS, user, PATHS));
    out[`${user} write`] = Object.fromEntries(await svc.canWriteBatch(WS, user, PATHS));
    out[`${user} download`] = Object.fromEntries(await svc.canDownloadBatch(WS, user, PATHS));
    for (const p of PATHS) {
      out[`${user} reads ${p}`] = await svc.canRead(WS, user, p);
      out[`${user} writes ${p}`] = await svc.canWrite(WS, user, p);
    }
    const head = await svc.canReadBatchAtRef(WS, 'HEAD', user, PATHS);
    out[`${user} read at HEAD`] = head && Object.fromEntries(head);
    const main = await svc.canReadBatchAtRef(WS, 'main', user, PATHS);
    out[`${user} read at main`] = main && Object.fromEntries(main);
    out[`${user} moves Open/Doc.md`] = await svc.previewAccessAfterRelocation(WS, user, 'Open/Doc.md', 'Team/Doc.md');
    out[`${user} moves Hidden`] = await svc.previewAccessAfterRelocation(WS, user, 'Hidden', 'Team/Hidden');
  }
  out.everyone = Object.fromEntries(await svc.canReadAsEveryoneBatch(WS, PATHS));
  out.writersAtHead = await svc.eligibleWritersAtRef(WS, 'HEAD', 'Open/Doc.md');
  out.holders = await svc.prospectiveHolders(WS, 'Open/Doc.md', 'Team/Doc.md');
  out.admins = (await svc.adminEmails()).sort();
  out.restoreHiddenRules = await svc.canRestorePlatformFile(WS, 'admin@x.io', 'Hidden/access.md');
  out.restoreDraftRules = await svc.canRestorePlatformFile(WS, 'admin@x.io', 'Draft/access.md');
  return out;
}

describe('the access check of a draft with no checkout and a save not in a commit yet', () => {
  type Row = { path: string; blobId: string | null; mode: string | null; saveId: string; touchesAccess: boolean };
  const closed = '---\nread:\n  - deny everyone\n  - Admin\n---\n# new, closed\n';

  async function withSave() {
    const rows: Row[] = [];
    const ws = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
    const repo = path.join(root, 'workspaces.repository', 'knowledge-base.git');
    ws.readCheckoutlessFromStore(realDisk(), new GitStoreObjects(new NodeGitRunner(), repo), { savesOf: async (id) => (id === WS ? rows : []) });
    return { ws, rows, repo };
  }

  it('answers by the rules the save wrote, at once, and makes no checkout', async () => {
    const { ws, rows, repo } = await withSave();
    const svc = accessOf(ws);
    // Before the save: the draft's page is everyone's.
    expect(await svc.canRead(WS, 'out@x.io', 'Draft/New.md')).toBe(true);
    // The save closes it to all but the admins, and is not in a commit yet.
    rows.push({ path: 'Draft/New.md', blobId: await new GitDraftStore(new NodeGitRunner(), repo).putContent(Buffer.from(closed)), mode: '100644', saveId: 's1', touchesAccess: true });
    expect(await svc.canRead(WS, 'out@x.io', 'Draft/New.md')).toBe(false);
    expect(Object.fromEntries(await svc.canReadBatch(WS, 'mem@x.io', ['Draft/New.md', 'Hidden/Plan.md']))).toEqual({ 'Draft/New.md': false, 'Hidden/Plan.md': true });
    expect(await svc.canRead(WS, 'admin@x.io', 'Draft/New.md')).toBe(true);
    // The save undone (its row gone, nothing committed): the commit's own rules answer again, at once.
    rows.length = 0;
    expect(await svc.canRead(WS, 'out@x.io', 'Draft/New.md')).toBe(true);
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);
});

describe('the access check reads a draft with no checkout at its commit', () => {
  it('answers as the draft checkout answers, and makes no checkout', async () => {
    const ws = workspaces();
    // The default branch has its checkout, as on a deployment, and the shared
    // repository's `HEAD` names it (where git's default branch is `main`): a
    // read of `HEAD` there in place of the draft's commit answers `main`'s rules.
    await ws.getOrCreateForBranch('main');
    await git(root, ['-C', path.join(root, 'workspaces.repository', 'knowledge-base.git'), 'symbolic-ref', 'HEAD', 'refs/heads/main']);
    const fromStore = await answers(accessOf(ws));
    expect(await exists(checkoutDir())).toBe(false);

    // The draft's own rules, not the default branch's.
    expect(fromStore['out@x.io read']).toMatchObject({ 'Hidden/Plan.md': true, 'Open/Doc.md': false, 'Team/Notes.md': true });
    expect(fromStore['mem@x.io read']).toMatchObject({ 'Open/Doc.md': false, 'Draft/New.md': true });
    expect(fromStore['admin@x.io read']).toMatchObject({ 'Open/Doc.md': true });
    expect(fromStore['out@x.io read at HEAD']).toMatchObject({ 'Hidden/Plan.md': true, 'Open/Doc.md': false });
    // And at `main`, the default branch's.
    expect(fromStore['out@x.io read at main']).toMatchObject({ 'Hidden/Plan.md': false, 'Open/Doc.md': true, 'Team/Notes.md': false });

    // The same draft checked out, checked by a service that remembers nothing: every answer the same.
    await ws.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(true);
    const fromCheckout = await answers(accessOf(ws));
    expect(fromStore).toEqual(fromCheckout);
  }, 180_000);

  it('follows the draft into a checkout made after it was read with none, with the commits it gained since', async () => {
    const ws = workspaces();
    await ws.getOrCreateForBranch('main');
    const svc = accessOf(ws);
    expect(await svc.canRead(WS, 'out@x.io', 'Draft/New.md')).toBe(true);
    expect(await exists(checkoutDir())).toBe(false);

    // The draft moves on (its folder closed to all but the admins), and is then checked out.
    const seed = path.join(root, 'seed');
    await writeAll(seed, { 'Draft/access.md': '---\nread:\n  - deny everyone\n  - Admin\n---\n' });
    await git(seed, ['add', '-A']);
    await git(seed, ['commit', '-qm', 'close the draft folder']);
    await git(seed, ['push', '-q', 'origin', DRAFT]);
    await git(root, ['-C', path.join(root, 'workspaces.repository', 'knowledge-base.git'), 'fetch', '-q', 'origin']);
    await ws.getOrCreateForBranch(DRAFT);
    expect(await exists(checkoutDir())).toBe(true);

    // The same service, which read the draft before: the checkout's rules answer.
    expect(await svc.canRead(WS, 'out@x.io', 'Draft/New.md')).toBe(false);
    expect(await accessOf(ws).canRead(WS, 'out@x.io', 'Draft/New.md')).toBe(false);
  }, 180_000);

  /**
   * `Open/Doc.md` denies everyone but the admins in its own frontmatter, in a
   * folder everyone may read. When git cannot be asked for the file, "it has
   * no rules of its own" would open it: the check fails instead.
   */
  it('does not drop a file\'s own deny when git cannot be asked for the file: the check fails', async () => {
    const repository = path.join(root, 'workspaces.repository', 'knowledge-base.git');
    const objects = new GitStoreObjects(new NodeGitRunner(), repository);
    // Every read of this one file's bytes fails once `down`, whichever way it is read; everything else reads.
    const down = { file: '' };
    const refuse = () => Promise.reject(new Error('the object store is unavailable'));
    const failing = new Proxy(objects, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver) as unknown;
        if (typeof value !== 'function') return value;
        const real = (value as (...args: unknown[]) => unknown).bind(target);
        if (property === 'head' || property === 'blob') return (id: string, ...rest: unknown[]) => (id === down.file ? refuse() : real(id, ...rest));
        if (property === 'blobsMany') return (ids: readonly string[]) => (ids.includes(down.file) ? refuse() : real(ids));
        return real;
      },
    });
    const ws = newWorkspaceService(path.join(root, 'workspaces'), upstream, KB, realDisk(), new NodeGitRunner());
    ws.readCheckoutlessFromStore(realDisk(), failing);
    await ws.getOrCreateForBranch('main');
    const svc = accessOf(ws);
    // Readable git: the file's own deny holds.
    expect(await svc.canRead(WS, 'out@x.io', 'Open/Doc.md')).toBe(false);
    down.file = (await git(root, ['-C', repository, 'rev-parse', `refs/remotes/origin/${DRAFT}:Open/Doc.md`])).trim();
    // Not an answer at all, neither yes nor no: the rules could not be read (a 503).
    await expect(accessOf(ws).canRead(WS, 'out@x.io', 'Open/Doc.md')).rejects.toMatchObject({
      name: 'AccessUnreadableError',
      status: 503,
    });
    expect(await exists(checkoutDir())).toBe(false);
  }, 180_000);

  it('takes HEAD for the draft commit, and refuses what only a checkout has', () => {
    const c = 'a'.repeat(40);
    expect(refAtCommit('HEAD', c)).toBe(c);
    expect(refAtCommit('@', c)).toBe(c);
    expect(refAtCommit('HEAD~2', c)).toBe(`${c}~2`);
    expect(refAtCommit('HEAD^', c)).toBe(`${c}^`);
    expect(refAtCommit('ORIG_HEAD', c)).toBeNull();
    expect(refAtCommit('MERGE_HEAD', c)).toBeNull();
    expect(refAtCommit('HEAD@{1}', c)).toBeNull();
    expect(refAtCommit('refs/worktree/x', c)).toBeNull();
    expect(refAtCommit('main', c)).toBe('main');
    expect(refAtCommit('origin/HEAD', c)).toBe('origin/HEAD');
    expect(refAtCommit('refs/heads/ann/draft', c)).toBe('refs/heads/ann/draft');
  });

  it('anchors every revision step after HEAD to the draft commit, and refuses every other suffix', () => {
    const c = 'a'.repeat(40);
    // Peels and chained steps stay on the draft's commit, never reach the repository's HEAD.
    expect(refAtCommit('HEAD^{commit}', c)).toBe(`${c}^{commit}`);
    expect(refAtCommit('HEAD^{}', c)).toBe(`${c}^{}`);
    expect(refAtCommit('@^{commit}', c)).toBe(`${c}^{commit}`);
    expect(refAtCommit('HEAD~1^{tree}', c)).toBe(`${c}~1^{tree}`);
    expect(refAtCommit('HEAD^2~3', c)).toBe(`${c}^2~3`);
    expect(refAtCommit('@~', c)).toBe(`${c}~`);
    // A path, a range, a reflog, a search: refused.
    expect(refAtCommit('HEAD:Open/Doc.md', c)).toBeNull();
    expect(refAtCommit('HEAD~1:Open/Doc.md', c)).toBeNull();
    expect(refAtCommit('HEAD..main', c)).toBeNull();
    expect(refAtCommit('HEAD~1..main', c)).toBeNull();
    expect(refAtCommit('HEAD^@', c)).toBeNull();
    expect(refAtCommit('HEAD^{/fix}', c)).toBeNull();
    expect(refAtCommit('@{1}', c)).toBeNull();
    expect(refAtCommit('@{u}', c)).toBeNull();
    // A per-checkout name with a suffix is still the checkout's.
    expect(refAtCommit('ORIG_HEAD^{}', c)).toBeNull();
    expect(refAtCommit('MERGE_HEAD~1', c)).toBeNull();
    expect(refAtCommit('FETCH_HEAD:x', c)).toBeNull();
    // A branch that only begins with the letters is a name like any other.
    expect(refAtCommit('HEADquarters', c)).toBe('HEADquarters');
    expect(refAtCommit('HEAD-notes', c)).toBe('HEAD-notes');
    expect(refAtCommit('HEAD.notes', c)).toBe('HEAD.notes');
    expect(refAtCommit('HEAD@x', c)).toBe('HEAD@x');
    expect(refAtCommit('MYHEAD', c)).toBe('MYHEAD');
    expect(refAtCommit('MYHEAD~1', c)).toBe('MYHEAD~1');
    expect(refAtCommit('@x', c)).toBe('@x');
  });

  it('refuses every name only a checkout has, and every range, path and reflog', () => {
    const c = 'a'.repeat(40);
    for (const ref of [
      'AUTO_MERGE',
      'AUTO_MERGE^{tree}',
      'CHERRY_PICK_HEAD',
      'REBASE_HEAD~1',
      'BISECT_EXPECTED_REV',
      'worktrees/other/HEAD',
      'worktrees/other/refs/bisect/bad',
      'main-worktree/HEAD',
      'main-worktree/HEAD~1',
      'refs/rewritten/onto',
      'refs/bisect/bad',
      'main..HEAD',
      'main...feature',
      'main:Open/Doc.md',
      'main@{1}',
      'feature@{u}',
    ]) {
      expect(refAtCommit(ref, c), ref).toBeNull();
    }
    // Another checkout's own refs through git's spellings for them, refused...
    for (const ref of ['worktrees/other/AUTO_MERGE', 'worktrees/other/refs/rewritten/x', 'main-worktree/ORIG_HEAD', 'main-worktree/refs/worktree/y']) {
      expect(refAtCommit(ref, c), ref).toBeNull();
    }
    // ...but a branch merely named under those words is a branch.
    expect(refAtCommit('worktrees/notes', c)).toBe('worktrees/notes');
    expect(refAtCommit('worktrees/team/plan', c)).toBe('worktrees/team/plan');
    expect(refAtCommit('main-worktree/draft~1', c)).toBe('main-worktree/draft~1');
    // Shared names, with steps, are asked as they are.
    expect(refAtCommit('main^{commit}', c)).toBe('main^{commit}');
    expect(refAtCommit('origin/ann/draft~2', c)).toBe('origin/ann/draft~2');
  });

  it('answers HEAD with a peel at the draft commit, not the default branch', async () => {
    const ws = workspaces();
    await ws.getOrCreateForBranch('main');
    await git(root, ['-C', path.join(root, 'workspaces.repository', 'knowledge-base.git'), 'symbolic-ref', 'HEAD', 'refs/heads/main']);
    {
      const svc = accessOf(ws);
      for (const ref of ['HEAD^{commit}', 'HEAD^{}', '@^{commit}']) {
        const at = await svc.canReadBatchAtRef(WS, ref, 'out@x.io', PATHS);
        expect(at && Object.fromEntries(at), ref).toMatchObject({ 'Hidden/Plan.md': true, 'Open/Doc.md': false, 'Team/Notes.md': true });
      }
      expect(await svc.canReadBatchAtRef(WS, 'HEAD:Open/Doc.md', 'out@x.io', PATHS)).toBeNull();
    }
    expect(await exists(checkoutDir())).toBe(false);
  }, 120_000);
});
