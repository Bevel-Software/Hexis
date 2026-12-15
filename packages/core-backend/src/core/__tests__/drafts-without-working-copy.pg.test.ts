import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { workspaceIdForBranch } from '../../shared/workspace-id.js';
import { KB, startPersonalPlatform, type Answer, type PersonalPlatform } from './personal-platform.js';

/**
 * A draft never has a working copy (4fa0b2562): its whole life through the
 * agent tools and the app's routes on a whole server, real git and Postgres,
 * and after every step nothing of it under the workspaces root. Runs where
 * `TEST_DATABASE_URL` names a server.
 */

const run = promisify(execFile);

async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > until) throw new Error(`never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const ok = (res: Answer, what: string): Record<string, unknown> => {
  expect(res.status, `${what}: ${JSON.stringify(res.body).slice(0, 600)}`).toBe(200);
  return res.body;
};

describe.skipIf(!PG_ADMIN_URL)('a draft never has a working copy, on a whole server', () => {
  let p: PersonalPlatform;
  const before = process.env.KB_SAVE_BUNDLE_WINDOW_MS;

  beforeAll(async () => {
    process.env.KB_SAVE_BUNDLE_WINDOW_MS = '1000';
    // An existing deployment's root access.md, as the old template seeded it: Admin may download (the zip route).
    p = await startPersonalPlatform({ seeded: { 'access.md': '---\n# The access a new knowledge base starts with.\n---\nwrite:\n  - role/Admin\ndownload:\n  - role/Admin\n' } });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
    if (before === undefined) delete process.env.KB_SAVE_BUNDLE_WINDOW_MS;
    else process.env.KB_SAVE_BUNDLE_WINDOW_MS = before;
  }, PG_TEST_TIMEOUT);

  const gitOf = async (args: string[]) => (await run('git', ['-C', p.repository, ...args])).stdout.trim();
  const plain = (ref: string) => ref.replace(/^~[^~]+~/, '');
  /** What is under the workspaces root for `branch`: nothing, for a draft. */
  /** The branch's reference, its repository in it, whichever form a tool answered. */
  const refOf = (branch: string) => (branch.startsWith('~') ? branch : `~primary~${branch}`);
  const onDisk = async (branch: string): Promise<string[]> => {
    const found: string[] = [];
    // Under its workspace id (the reference's), and under any entry of the root that names it some other way.
    for (const entry of await fs.readdir(p.workspacesRoot).catch(() => [] as string[])) {
      if (entry !== workspaceIdForBranch(refOf(branch)) && !decodeURIComponent(entry).endsWith(plain(branch))) continue;
      const names = await fs.readdir(path.join(p.workspacesRoot, entry), { recursive: true }).catch(() => [] as string[]);
      found.push(entry, ...names.map((n) => `${entry}/${String(n)}`));
    }
    return found;
  };
  const noFolder = async (branch: string, after: string) => expect(await onDisk(branch), `after ${after}`).toEqual([]);
  const draftOf = async (name: string): Promise<string> =>
    (ok(await p.admin.tool('create_branch', { branch: 'main', name }), 'create_branch').branch as { name: string }).name;
  const bundled = (draft: string, rel: string, content: string) =>
    eventually(`${rel} committed on ${draft}`, async () => (await gitOf(['show', `${plain(draft)}:${rel}`]).catch(() => null)) === content);

  // B4: the embed's propose writes to the person's suggestions branch, a draft (embed.service.ts `propose`).
  it('proposes from an embed onto the suggestions draft, read from the repository, with no folder; a second proposal reuses it', async () => {
    const reference = 'KnowledgeBase/Guide.md';
    const { token } = await p.core.embedService.mintForUser({ userId: p.admin.id, reference });
    const first = ok(await p.admin.call('POST', '/embed/propose', { token, content: '# Guide, proposed\n' }), 'propose');
    const draft = String(first.branch);
    expect(draft).not.toMatch(/^(~primary~)?main$/);
    // Committed and pushed before the answer, on the draft only.
    expect(await gitOf(['show', `${plain(draft)}:${reference}`])).toBe('# Guide, proposed');
    expect(await gitOf(['show', `main:${reference}`])).not.toContain('proposed');
    expect(String(ok(await p.admin.tool('read_file', { branch: draft, path: `${KB}/${reference}` }), 'read draft').content)).toBe('# Guide, proposed\n');
    await noFolder(draft, 'propose');

    const second = ok(await p.admin.call('POST', '/embed/propose', { token, content: '# Guide, proposed again\n' }), 'propose again');
    expect(second.branch).toBe(first.branch);
    expect(await gitOf(['show', `${plain(draft)}:${reference}`])).toBe('# Guide, proposed again');
    await noFolder(draft, 'second propose');
  }, PG_TEST_TIMEOUT);

  it('lives through the agent tools with no folder: write, edit, read, list, grep, stat, copy, move, mkdir, delete, status, history, compare, read at, change request, merge', async () => {
    const draft = await draftOf('admin/tools-life');
    await noFolder(draft, 'create_branch');
    const at = (rel: string) => `${KB}/KnowledgeBase/Life/${rel}`;
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['write_file', async () => ok(await p.admin.tool('write_file', { branch: draft, path: at('a.md'), content: 'alpha\n' }), 'write_file')],
      ['edit_file', async () => ok(await p.admin.tool('edit_file', { branch: draft, path: at('a.md'), old_string: 'alpha', new_string: 'alpha edited' }), 'edit_file')],
      ['read_file', async () => expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('a.md') }), 'read_file').content).toBe('alpha edited\n')],
      ['list_files', async () => expect(JSON.stringify(ok(await p.admin.tool('list_files', { branch: draft, path: `${KB}/KnowledgeBase/Life` }), 'list_files'))).toContain('a.md')],
      ['grep under a path', async () => expect(JSON.stringify(ok(await p.admin.tool('grep', { branch: draft, pattern: 'alpha edited', path: `${KB}/KnowledgeBase/Life` }), 'grep under a path'))).toContain('a.md')],
      ['grep the seeded guide', async () => expect(JSON.stringify(ok(await p.admin.tool('grep', { branch: draft, pattern: 'Guide' }), 'grep the seeded guide'))).toContain('Guide.md')],
      ['file_stat', async () => ok(await p.admin.tool('file_stat', { branch: draft, path: at('a.md') }), 'file_stat')],
      ['copy_file', async () => ok(await p.admin.tool('copy_file', { branch: draft, src: at('a.md'), dest: at('copy.md') }), 'copy_file')],
      ['move_file', async () => ok(await p.admin.tool('move_file', { branch: draft, src: at('copy.md'), dest: at('moved/copy.md') }), 'move_file')],
      ['mkdir', async () => ok(await p.admin.tool('mkdir', { branch: draft, path: at('empty') }), 'mkdir')],
      ['write_file b', async () => ok(await p.admin.tool('write_file', { branch: draft, path: at('b.md'), content: 'bravo\n' }), 'write_file b')],
      ['delete_file', async () => ok(await p.admin.tool('delete_file', { branch: draft, path: at('b.md') }), 'delete_file')],
      ['read moved', async () => expect(ok(await p.admin.tool('read_file', { branch: draft, path: at('moved/copy.md') }), 'read moved').content).toBe('alpha edited\n')],
      ['branch_status', async () => ok(await p.admin.tool('branch_status', { branch: draft }), 'branch_status')],
    ];
    const failed: string[] = [];
    for (const [name, step] of steps) {
      await step().catch((err: unknown) => failed.push(`${name}: ${String(err).slice(0, 400)}`));
      const left = await onDisk(draft);
      if (left.length > 0) failed.push(`${name} left on disk: ${left.join(', ')}`);
    }
    expect(failed).toEqual([]);

    // Bundled: the saves are commits now.
    await bundled(draft, 'KnowledgeBase/Life/a.md', 'alpha edited');
    const changes = ok(await p.admin.tool('list_file_changes', { branch: draft, path: at('a.md') }), 'list_file_changes');
    expect(JSON.stringify(changes)).toMatch(/Update|Add|Create|file/i);
    for (const [from, to] of [['main', draft], ['main', plain(draft)], [`~primary~main`, draft]] as const) {
      const cmp = ok(await p.admin.tool('compare_file', { branch: draft, path: at('a.md'), from, to }), `compare_file ${from}..${to}`);
      expect(String(cmp.diff), `${from}..${to}`).toContain('+alpha edited');
    }
    const atMain = ok(await p.admin.tool('read_file_at', { branch: draft, path: `${KB}/KnowledgeBase/Guide.md`, at: 'main' }), 'read_file_at main');
    expect(String(atMain.content)).toContain('# Guide');
    await noFolder(draft, 'history and compare');

    const cr = ok(await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: 'Life' }), 'open_change_request');
    const files = ok(await p.admin.tool('list_change_request_files', { number: cr.number }), 'list_change_request_files');
    expect(JSON.stringify(files)).toContain('KnowledgeBase/Life/a.md');
    const merged = ok(await p.admin.tool('merge_change_request', { number: cr.number }), 'merge_change_request');
    expect(JSON.stringify(merged)).toMatch(/merged/);
    expect(ok(await p.admin.tool('read_file', { branch: 'main', path: at('a.md') }), 'read on main').content).toContain('alpha edited\n');
    await noFolder(draft, 'merge');
  }, PG_TEST_TIMEOUT * 3);

  // Fixed in e65f0045b (was pin 5 of round 1).
  it('finds a file saved on a draft and not bundled yet with a grep that names no path', async () => {
    const draft = await draftOf('admin/grep-saved');
    const file = `${KB}/KnowledgeBase/Grep/saved.md`;
    ok(await p.admin.tool('write_file', { branch: draft, path: file, content: 'zebra crossing\n' }), 'write_file');
    // Preconditions: the save is there, and a grep under its folder finds it.
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: file }), 'read_file').content).toBe('zebra crossing\n');
    expect(JSON.stringify(ok(await p.admin.tool('grep', { branch: draft, pattern: 'zebra', path: `${KB}/KnowledgeBase/Grep` }), 'grep under'))).toContain('saved.md');
    expect(JSON.stringify(ok(await p.admin.tool('grep', { branch: draft, pattern: 'zebra' }), 'grep'))).toContain('saved.md');
  }, PG_TEST_TIMEOUT);

  it('lives through the app routes with no folder: write, read, list, mkdir, move, delete, compare, share, update, flush, review, locks, zip, upload, unzip', async () => {
    const draft = await draftOf('admin/routes-life');
    // A route names the workspace by the branch's reference, its repository in it.
    const ws = encodeURIComponent(draft.startsWith('~') ? draft : `~primary~${draft}`);
    const q = (rel: string) => encodeURIComponent(`${KB}/KnowledgeBase/Routes/${rel}`);
    const zip = new AdmZip();
    zip.addFile('inner/one.md', Buffer.from('one\n'));
    zip.addFile('two.md', Buffer.from('two\n'));
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['PUT file', async () => ok(await p.admin.call('PUT', `/workspace/${ws}/file?path=${q('r.md')}`, { content: 'route\n' }), 'PUT file')],
      ['GET file', async () => expect(JSON.stringify(ok(await p.admin.call('GET', `/workspace/${ws}/file?path=${q('r.md')}`), 'GET file'))).toContain('route')],
      ['GET files', async () => expect(JSON.stringify(ok(await p.admin.call('GET', `/workspace/${ws}/files`), 'GET files'))).toContain('r.md')],
      ['POST directory', async () => ok(await p.admin.call('POST', `/workspace/${ws}/directory`, { path: `${KB}/KnowledgeBase/Routes/Dir` }), 'POST directory')],
      ['PUT file 2', async () => ok(await p.admin.call('PUT', `/workspace/${ws}/file?path=${q('gone.md')}`, { content: 'gone\n' }), 'PUT file 2')],
      ['PATCH move', async () => ok(await p.admin.call('PATCH', `/workspace/${ws}/file`, { oldPath: `${KB}/KnowledgeBase/Routes/gone.md`, newPath: `${KB}/KnowledgeBase/Routes/Dir/gone.md` }), 'PATCH move')],
      ['DELETE file', async () => ok(await p.admin.call('DELETE', `/workspace/${ws}/file?path=${q('Dir/gone.md')}`), 'DELETE file')],
      ['branch-status', async () => ok(await p.admin.call('GET', `/workspace/${ws}/workflow/branch-status`), 'branch-status')],
      ['review', async () => ok(await p.admin.call('GET', `/workspace/${ws}/review`), 'review')],
      ['lock', async () => ok(await p.admin.call('POST', `/workspace/${ws}/workflow/locks`, { branch: draft, path: `${KB}/KnowledgeBase/Routes/r.md` }), 'lock')],
      ['heartbeat', async () => ok(await p.admin.call('POST', `/workspace/${ws}/workflow/locks/heartbeat`, { branch: draft, path: `${KB}/KnowledgeBase/Routes/r.md` }), 'heartbeat')],
      ['locks', async () => ok(await p.admin.call('GET', `/workspace/${ws}/workflow/locks?branch=${encodeURIComponent(draft)}&path=${q('r.md')}`), 'locks')],
      ['release', async () => ok(await p.admin.call('DELETE', `/workspace/${ws}/workflow/locks?branch=${encodeURIComponent(draft)}&path=${q('r.md')}`), 'release')],
      ['upload', async () => {
        const res = await p.admin.raw('POST', `/workspace/${ws}/upload?path=${q('bundle.zip')}`, zip.toBuffer());
        expect(res.status, res.bytes.toString().slice(0, 400)).toBe(200);
      }],
      ['unzip', async () => ok(await p.admin.call('POST', `/workspace/${ws}/unzip`, { path: `${KB}/KnowledgeBase/Routes/bundle.zip`, destination: `${KB}/KnowledgeBase/Routes/Unzipped` }), 'unzip')],
      ['read unzipped', async () => expect(JSON.stringify(ok(await p.admin.call('GET', `/workspace/${ws}/file?path=${q('Unzipped/inner/one.md')}`), 'read unzipped'))).toContain('one')],
      ['zip folder', async () => {
        const res = await p.admin.raw('GET', `/workspace/${ws}/folder/zip?download=1&path=${q('')}`);
        expect(res.status, res.bytes.toString().slice(0, 400)).toBe(200);
        expect(new AdmZip(res.bytes).getEntries().map((e) => e.entryName).join(' ')).toContain('r.md');
      }],
      ['flush', async () => ok(await p.admin.call('POST', `/workspace/${ws}/flush`), 'flush')],
      ['share', async () => ok(await p.admin.call('POST', `/workspace/${ws}/workflow/share`), 'share')],
      ['update-from-remote', async () => ok(await p.admin.call('POST', `/workspace/${ws}/workflow/update-from-remote`), 'update-from-remote')],
    ];
    const failed: string[] = [];
    for (const [name, step] of steps) {
      await step().catch((err: unknown) => failed.push(`${name}: ${String(err).slice(0, 400)}`));
      const left = await onDisk(draft);
      if (left.length > 0) failed.push(`${name} left on disk: ${left.join(', ')}`);
    }
    expect(failed).toEqual([]);
    // Share bundled the saves at once: on the host.
    expect(await gitOf(['show', `${plain(draft)}:KnowledgeBase/Routes/r.md`])).toBe('route');
    for (const [from, to] of [['main', plain(draft)], ['~primary~main', draft]] as const) {
      const res = ok(await p.admin.call('GET', `/workspace/${ws}/workflow/compare-file?path=${q('r.md')}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`), `compare-file ${from}..${to}`);
      expect(String(res.diff), `${from}..${to}`).toContain('+route');
    }
    await noFolder(draft, 'compare-file');
  }, PG_TEST_TIMEOUT * 3);
});

/**
 * The same server with saves held (a long bundle window): what a draft reads
 * before its saves are commits, what is left on disk by a release before, and
 * the callers swept for a draft as the branch.
 */
describe.skipIf(!PG_ADMIN_URL)('a draft whose saves are held, on a whole server', () => {
  let p: PersonalPlatform;
  const before = process.env.KB_SAVE_BUNDLE_WINDOW_MS;

  beforeAll(async () => {
    process.env.KB_SAVE_BUNDLE_WINDOW_MS = '600000';
    p = await startPersonalPlatform();
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
    if (before === undefined) delete process.env.KB_SAVE_BUNDLE_WINDOW_MS;
    else process.env.KB_SAVE_BUNDLE_WINDOW_MS = before;
  }, PG_TEST_TIMEOUT);

  const gitOf = async (args: string[]) => (await run('git', ['-C', p.repository, ...args])).stdout.trim();
  const plain = (ref: string) => ref.replace(/^~[^~]+~/, '');
  const refOf = (branch: string) => (branch.startsWith('~') ? branch : `~primary~${branch}`);
  const wsOf = (branch: string) => encodeURIComponent(refOf(branch));
  const draftOf = async (name: string): Promise<string> =>
    (ok(await p.admin.tool('create_branch', { branch: 'main', name }), 'create_branch').branch as { name: string }).name;
  const share = async (draft: string) => ok(await p.admin.call('POST', `/workspace/${wsOf(draft)}/workflow/share`), 'share');
  /** The server's repository, beside the workspaces root or under the backups root. */
  const repositoryDir = async (): Promise<string> => {
    for (const dir of [path.join(`${p.workspacesRoot}.repository`, '.kb-repositories', 'primary', `${KB}.git`), path.join(p.backupsRoot, '.kb-repositories', 'primary', `${KB}.git`)]) {
      if (await fs.access(path.join(dir, 'HEAD')).then(() => true, () => false)) return dir;
    }
    throw new Error('the server has no repository on disk');
  };
  /** What a release before left at a draft's path: a worktree of the server's repository at the draft's tip. */
  const leftWorkingCopy = async (draft: string): Promise<string> => {
    const repo = await repositoryDir();
    await run('git', ['-C', repo, 'fetch', '-q', 'origin']);
    const co = path.join(p.workspacesRoot, workspaceIdForBranch(refOf(draft)), KB);
    await fs.mkdir(path.dirname(co), { recursive: true });
    await run('git', ['-C', repo, 'worktree', 'add', '-q', '-B', plain(draft), co, `refs/remotes/origin/${plain(draft)}`]);
    return co;
  };
  const identity = ['-c', 'user.name=Old Release', '-c', 'user.email=old@example.com'];

  // Finding C, fixed in 466b24d65: what waits on either side is committed before the diff.
  it('compares a file that is only a save on the draft (not bundled yet) through compare_file, with plain names and references', async () => {
    const draft = await draftOf('admin/compare-saved');
    const file = `${KB}/KnowledgeBase/Compare/only-saved.md`;
    ok(await p.admin.tool('write_file', { branch: draft, path: file, content: 'saved, not bundled\n' }), 'write_file');
    // Precondition: read at once, and not committed.
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: file }), 'read_file').content).toBe('saved, not bundled\n');
    await expect(gitOf(['show', `${plain(draft)}:KnowledgeBase/Compare/only-saved.md`])).rejects.toThrow();
    const cmp = ok(await p.admin.tool('compare_file', { branch: draft, path: file, from: 'main', to: plain(draft) }), 'compare_file');
    expect(String(cmp.diff)).toContain('+saved, not bundled');
  }, PG_TEST_TIMEOUT);

  it('compares a file that is only a save on the draft (not bundled yet) through the app compare route', async () => {
    const draft = await draftOf('admin/compare-saved-route');
    const file = `${KB}/KnowledgeBase/Compare/only-saved.md`;
    ok(await p.admin.tool('write_file', { branch: draft, path: file, content: 'saved, not bundled\n' }), 'write_file');
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: file }), 'read_file').content).toBe('saved, not bundled\n');
    const res = ok(await p.admin.call('GET', `/workspace/${wsOf(draft)}/workflow/compare-file?path=${encodeURIComponent(file)}&from=main&to=${encodeURIComponent(plain(draft))}`), 'compare-file');
    expect(String(res.diff)).toContain('+saved, not bundled');
  }, PG_TEST_TIMEOUT);

  it('compares the same file once the saves are bundled, by tool and by route, with plain names and references', async () => {
    const draft = await draftOf('admin/compare-bundled');
    const file = `${KB}/KnowledgeBase/Compare/bundled.md`;
    ok(await p.admin.tool('write_file', { branch: draft, path: file, content: 'bundled now\n' }), 'write_file');
    const empty = ok(await p.admin.tool('compare_file', { branch: draft, path: file, from: 'main', to: plain(draft) }), 'compare_file before');
    // What it answers before the bundle (finding C): recorded, not required.
    console.info(`compare_file before the bundle answered: ${JSON.stringify(empty.diff)}`);
    await share(draft);
    expect(await gitOf(['show', `${plain(draft)}:KnowledgeBase/Compare/bundled.md`])).toBe('bundled now');
    for (const [from, to] of [['main', plain(draft)], ['~primary~main', refOf(draft)]] as const) {
      expect(String(ok(await p.admin.tool('compare_file', { branch: draft, path: file, from, to }), 'tool').diff), `tool ${from}..${to}`).toContain('+bundled now');
      const route = ok(await p.admin.call('GET', `/workspace/${wsOf(draft)}/workflow/compare-file?path=${encodeURIComponent(file)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`), 'route');
      expect(String(route.diff), `route ${from}..${to}`).toContain('+bundled now');
    }
  }, PG_TEST_TIMEOUT);

  it('reads a draft from the repository, not from a folder a release before left at its path, and writes it as saves', async () => {
    const draft = await draftOf('admin/left-folder');
    const file = `${KB}/KnowledgeBase/Guide.md`;
    const co = await leftWorkingCopy(draft);
    await fs.writeFile(path.join(co, 'KnowledgeBase/Guide.md'), '# Only in the folder\n');
    await fs.writeFile(path.join(co, 'KnowledgeBase/only-folder.md'), 'only in the folder\n');
    expect(String(ok(await p.admin.tool('read_file', { branch: draft, path: file }), 'read_file').content)).toContain('# Guide');
    expect((await p.admin.tool('read_file', { branch: draft, path: `${KB}/KnowledgeBase/only-folder.md` })).status).toBe(404);
    expect(JSON.stringify(ok(await p.admin.call('GET', `/workspace/${wsOf(draft)}/files`), 'files'))).not.toContain('only-folder.md');
    ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/KnowledgeBase/new.md`, content: 'a save\n' }), 'write_file');
    expect(ok(await p.admin.tool('read_file', { branch: draft, path: `${KB}/KnowledgeBase/new.md` }), 'read').content).toBe('a save\n');
    // Nothing was written into the folder.
    await expect(fs.access(path.join(co, 'KnowledgeBase/new.md'))).rejects.toThrow();
    expect(await fs.readFile(path.join(co, 'KnowledgeBase/Guide.md'), 'utf8')).toBe('# Only in the folder\n');
  }, PG_TEST_TIMEOUT);

  it('folds a working copy left by a release before into the repository at the next start, and the draft reads it, takes a write, and has no folder', async () => {
    const draft = await draftOf('admin/fold-in');
    const co = await leftWorkingCopy(draft);
    await fs.writeFile(path.join(co, 'KnowledgeBase/committed.md'), 'committed in the folder\n');
    await run('git', ['-C', co, 'add', '-A']);
    await run('git', ['-C', co, ...identity, 'commit', '-qm', 'Unpushed in the folder']);
    await fs.writeFile(path.join(co, 'KnowledgeBase/uncommitted.md'), 'saved in the folder\n');
    await p.core.kbStartupRunner.runAll();
    const read = async (rel: string) => ok(await p.admin.tool('read_file', { branch: draft, path: `${KB}/KnowledgeBase/${rel}` }), rel).content;
    expect(await read('committed.md')).toBe('committed in the folder\n');
    expect(await read('uncommitted.md')).toBe('saved in the folder\n');
    expect(await gitOf(['log', '-1', '--format=%s', plain(draft)])).toBe('Keep the changes saved before the upgrade');
    ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/KnowledgeBase/after.md`, content: 'after the start\n' }), 'write after');
    expect(await read('after.md')).toBe('after the start\n');
    await share(draft);
    expect(await gitOf(['show', `${plain(draft)}:KnowledgeBase/after.md`])).toBe('after the start');
    expect(await fs.readdir(path.join(p.workspacesRoot, workspaceIdForBranch(refOf(draft)))).catch(() => [])).toEqual([]);
  }, PG_TEST_TIMEOUT * 2);

  it('merges a branch into a draft with merge_branch, its saves bundled first, and makes no folder', async () => {
    const draft = await draftOf('admin/merge-into');
    const source = await draftOf('admin/merge-source');
    ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/KnowledgeBase/Into/held.md`, content: 'held save\n' }), 'write draft');
    ok(await p.admin.tool('write_file', { branch: source, path: `${KB}/KnowledgeBase/Into/from-source.md`, content: 'from the source\n' }), 'write source');
    await share(source);
    const merged = ok(await p.admin.tool('merge_branch', { source, target: draft }), 'merge_branch');
    expect(JSON.stringify(merged)).toMatch(/merged/);
    expect(await gitOf(['show', `${plain(draft)}:KnowledgeBase/Into/from-source.md`])).toBe('from the source');
    expect(await gitOf(['show', `${plain(draft)}:KnowledgeBase/Into/held.md`])).toBe('held save');
    expect(await fs.readdir(path.join(p.workspacesRoot, workspaceIdForBranch(refOf(draft)))).catch(() => [])).toEqual([]);
  }, PG_TEST_TIMEOUT);

  /** The `hexis-merge-*` folders in the system's temporary folder. */
  const mergeDirs = async (): Promise<string[]> => (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('hexis-merge-')).sort();
  /** The worktrees of the server's repository other than itself. */
  const worktrees = async (): Promise<string[]> => {
    const repo = await repositoryDir();
    return (await run('git', ['-C', repo, 'worktree', 'list', '--porcelain'])).stdout
      .split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length)).filter((w) => path.resolve(w) !== path.resolve(repo));
  };

  // Fixed in fab5d0547: GitService.mergeChangeRequest runs in a working copy made for that one merge, detached at the target's tip.
  it('merges a change request whose target is a draft, and leaves no working copy of the merge behind', async () => {
    const dirsBefore = await mergeDirs();
    const worktreesBefore = await worktrees();
    const target = await draftOf('admin/cr-target');
    const source = await draftOf('admin/cr-source');
    await share(target);
    ok(await p.admin.tool('write_file', { branch: source, path: `${KB}/KnowledgeBase/Cr/proposed.md`, content: 'proposed\n' }), 'write source');
    await share(source);
    const cr = ok(await p.admin.tool('open_change_request', { sourceBranch: source, targetBranch: target, title: 'Into a draft' }), 'open_change_request');
    const files = ok(await p.admin.tool('list_change_request_files', { number: cr.number }), 'list_change_request_files');
    expect(JSON.stringify(files)).toContain('KnowledgeBase/Cr/proposed.md');
    ok(await p.admin.tool('merge_change_request', { number: cr.number }), 'merge_change_request');
    expect(await gitOf(['show', `${plain(target)}:KnowledgeBase/Cr/proposed.md`])).toBe('proposed');
    expect(String(ok(await p.admin.tool('read_file', { branch: target, path: `${KB}/KnowledgeBase/Cr/proposed.md` }), 'read on target').content)).toBe('proposed\n');
    // No working copy of the merge is left: not in the temporary folder, not among the repository's worktrees.
    expect((await mergeDirs()).filter((d) => !dirsBefore.includes(d))).toEqual([]);
    expect(await worktrees()).toEqual(worktreesBefore);
    expect(await fs.readdir(path.join(p.workspacesRoot, workspaceIdForBranch(refOf(target)))).catch(() => [])).toEqual([]);
  }, PG_TEST_TIMEOUT);

  // Production: after the merge, VersionControlService.retireMergedSourceBranch (version-control.service.ts:5185) opens the
  // TARGET with getOrCreateForBranch, which throws for a draft ("… is a draft: it has no working copy on disk"); the warning
  // "could not retire the merged source branch of change request #N (non-fatal)" is logged and the source stays on the host.
  // pullMergeTarget (:4721) fails the same way, logged and harmless (a draft is read from the repository).
  it.fails('retires the source branch of a change request merged into a draft, as into a default branch', async () => {
    const target = await draftOf('admin/cr-retire-target');
    const source = await draftOf('admin/cr-retire-source');
    await share(target);
    ok(await p.admin.tool('write_file', { branch: source, path: `${KB}/KnowledgeBase/Cr/retire.md`, content: 'retire\n' }), 'write source');
    await share(source);
    const cr = ok(await p.admin.tool('open_change_request', { sourceBranch: source, targetBranch: target, title: 'Retire after' }), 'open_change_request');
    ok(await p.admin.tool('merge_change_request', { number: cr.number }), 'merge_change_request');
    expect(await gitOf(['show', `${plain(target)}:KnowledgeBase/Cr/retire.md`])).toBe('retire');
    await eventually('source retired on the host', async () => (await gitOf(['branch', '--list', plain(source)])) === '', 10_000);
  }, PG_TEST_TIMEOUT);

  it('answers the conflicts of a change request into a draft, merges nothing, and leaves no working copy behind', async () => {
    const dirsBefore = await mergeDirs();
    const worktreesBefore = await worktrees();
    const target = await draftOf('admin/cr-conflict-target');
    const source = await draftOf('admin/cr-conflict-source');
    const file = `${KB}/KnowledgeBase/Cr/both.md`;
    await share(target);
    ok(await p.admin.tool('write_file', { branch: source, path: file, content: 'on the source\n' }), 'write source');
    await share(source);
    // Opened while it merges clean (a conflicting request is refused at opening); the target moves after.
    const cr = ok(await p.admin.tool('open_change_request', { sourceBranch: source, targetBranch: target, title: 'Conflicts into a draft' }), 'open_change_request');
    ok(await p.admin.tool('write_file', { branch: target, path: file, content: 'on the target\n' }), 'write target');
    await share(target);
    const targetTip = await gitOf(['rev-parse', plain(target)]);
    const merged = ok(await p.admin.tool('merge_change_request', { number: cr.number }), 'merge_change_request');
    expect(merged).toMatchObject({ outcome: { kind: 'conflicts-need-resolution', conflictedPaths: ['KnowledgeBase/Cr/both.md'] } });
    expect(await gitOf(['rev-parse', plain(target)])).toBe(targetTip);
    expect(await gitOf(['show', `${plain(target)}:KnowledgeBase/Cr/both.md`])).toBe('on the target');
    expect((await mergeDirs()).filter((d) => !dirsBefore.includes(d))).toEqual([]);
    expect(await worktrees()).toEqual(worktreesBefore);
  }, PG_TEST_TIMEOUT);

  it('lists and loads a skill saved on a draft, and makes no folder', async () => {
    const draft = await draftOf('admin/skill-draft');
    const skill = '---\nname: draft-only-skill\ndescription: Only on the draft.\n---\n# Draft only\n';
    const listed = ok(await p.admin.tool('list_skills', {}), 'list_skills main');
    const someSkill = JSON.stringify(listed).match(/"path":"([^"]+)\/SKILL\.md"/)?.[1];
    const folder = someSkill ? path.posix.dirname(someSkill) : 'Plugins/Sales/skills';
    ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/${folder}/draft-only-skill/SKILL.md`, content: skill }), 'write skill');
    const onDraft = JSON.stringify(ok(await p.admin.tool('list_skills', { branch: draft }), 'list_skills draft'));
    expect(onDraft).toContain('draft-only-skill');
    expect(String(ok(await p.admin.tool('get_skill', { name: 'draft-only-skill', branch: draft }), 'get_skill').content ?? JSON.stringify(ok(await p.admin.tool('get_skill', { name: 'draft-only-skill', branch: draft }), 'get_skill')))).toContain('Draft only');
    expect(await fs.readdir(path.join(p.workspacesRoot, workspaceIdForBranch(refOf(draft)))).catch(() => [])).toEqual([]);
  }, PG_TEST_TIMEOUT);

  // Fixed in fab5d0547: `scanDisk` reads a draft through `readPlaceOf`.
  it('names a tool declared only on a draft in list_tool_setup (onBranchOnly)', async () => {
    const draft = await draftOf('admin/tool-draft');
    ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/Plugins/Draft Tools/plugin.json`, content: '{"name":"draft-tools"}\n' }), 'plugin.json');
    ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/Plugins/Draft Tools/mcp.json`, content: JSON.stringify({ mcpServers: { draftcrm: { type: 'streamable-http', url: 'https://draftcrm.example.com/mcp' } } }) }), 'mcp.json');
    await share(draft);
    const setup = ok(await p.admin.tool('list_tool_setup', { branch: draft }), 'list_tool_setup');
    expect(JSON.stringify(setup.onBranchOnly)).toContain('draftcrm');
    // Not on the default branch, and no folder made for the asking.
    expect(JSON.stringify(ok(await p.admin.tool('list_tool_setup', {}), 'list_tool_setup main'))).not.toContain('draftcrm');
    expect(await fs.readdir(path.join(p.workspacesRoot, workspaceIdForBranch(refOf(draft)))).catch(() => [])).toEqual([]);
  }, PG_TEST_TIMEOUT);

  it('names a tool declared only on a draft while it is a save, before the bundle', async () => {
    const draft = await draftOf('admin/tool-draft-saved');
    ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/Plugins/Saved Tools/plugin.json`, content: '{"name":"saved-tools"}\n' }), 'plugin.json');
    ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/Plugins/Saved Tools/mcp.json`, content: JSON.stringify({ mcpServers: { savedcrm: { type: 'streamable-http', url: 'https://savedcrm.example.com/mcp' } } }) }), 'mcp.json');
    await expect(gitOf(['show', `${plain(draft)}:Plugins/Saved Tools/mcp.json`])).rejects.toThrow();
    const setup = ok(await p.admin.tool('list_tool_setup', { branch: draft }), 'list_tool_setup');
    expect(JSON.stringify(setup.onBranchOnly)).toContain('savedcrm');
  }, PG_TEST_TIMEOUT);

  it('answers onBranchOnly [] for a branch that does not exist', async () => {
    const res = await p.admin.tool('list_tool_setup', { branch: 'admin/no-such-branch' });
    if (res.status === 200) expect(res.body.onBranchOnly ?? []).toEqual([]);
    else expect(res.status, JSON.stringify(res.body)).toBe(404);
  }, PG_TEST_TIMEOUT);

  it('answers conflicts when a draft is brought up to date with update_branch, and resolves them, with no folder', async () => {
    const draft = await draftOf('admin/pull-conflict');
    const file = `${KB}/KnowledgeBase/Guide.md`;
    ok(await p.admin.tool('write_file', { branch: draft, path: file, content: '# Guide, on the draft\n', mode: 'overwrite' }), 'write draft');
    await share(draft);
    ok(await p.admin.tool('write_file', { branch: 'main', path: file, content: '# Guide, on main\n', mode: 'overwrite' }), 'write main');
    // The default branch's write lands on the host on its own time: the update is asked once it has.
    await eventually('main written on the host', async () => (await gitOf(['show', 'main:KnowledgeBase/Guide.md']).catch(() => '')).includes('on main'));
    const first = ok(await p.admin.tool('update_branch', { branch: draft, from: 'main' }), 'update_branch');
    expect(JSON.stringify(first)).toMatch(/conflict/);
    const resolved = ok(await p.admin.tool('update_branch', { branch: draft, from: 'main', resolutions: [{ path: file, content: '# Guide, both\n' }] }), 'update_branch resolved');
    expect(JSON.stringify(resolved)).toMatch(/merged/);
    expect(String(ok(await p.admin.tool('read_file', { branch: draft, path: file }), 'read').content)).toContain('# Guide, both');
    expect(await fs.readdir(path.join(p.workspacesRoot, workspaceIdForBranch(refOf(draft)))).catch(() => [])).toEqual([]);
  }, PG_TEST_TIMEOUT);
});
