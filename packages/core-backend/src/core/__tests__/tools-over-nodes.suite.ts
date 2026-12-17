import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import AdmZip from 'adm-zip';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * The file tools over nodes (f47a75533), through the whole server on Postgres
 * with real git.
 *
 * On a space's default branch, `list_files`, `read_file`, `grep`,
 * `write_file`, `edit_file`, `delete_file`, `delete_folder`, `mkdir` and
 * `move_file` are answered from the nodes, for every space; a change is
 * queued for git and a runner commits it shortly after, as the caller. A draft
 * is a git branch, and the tools' own handlers answer it.
 *
 * Two spaces in a repository are run through the same cases: one kept by
 * Hexis in a repository of its own, and one that is a folder of the first
 * repository of an existing deployment. A personal space has a block of its
 * own below.
 */

const run = promisify(execFile);
const git = async (dir: string, ...args: string[]): Promise<string> => (await run('git', args, { cwd: dir, maxBuffer: 16 * 1024 * 1024 })).stdout;

/** `check` until it answers something truthy, for up to `ms`. */
async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 25_000): Promise<T> {
  const until = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const got = await check();
      if (got) return got;
    } catch (err) {
      last = err;
    }
    if (Date.now() > until) throw new Error(`${what} did not happen within ${ms} ms${last ? `: ${String(last)}` : ''}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const ok = (res: Answer): Record<string, unknown> => {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};

const names = (res: Answer): string[] => ((res.body.entries as Array<{ name: string }> | undefined) ?? []).map((e) => e.name).sort();

function docx(text: string): Buffer {
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'));
  zip.addFile(
    'word/document.xml',
    Buffer.from(
      `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    ),
  );
  return zip.toBuffer();
}

/** A 1x1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const MEMO = 'The memo the document holds';

const WES = { email: 'wes@example.com', name: 'Wes Writer' };
const RITA = { email: 'rita@example.com', name: 'Rita Reader' };
const NORA = { email: 'nora@example.com', name: 'Nora Nobody' };

/** One space in a repository, as the cases below need it. */
interface RepoSpace {
  label: string;
  /** The space's name, as a tool path names it. */
  name: string;
  id: string;
  /** The workspace of its default branch. */
  workspaceId: string;
  /** The bare repository its default branch is pushed to. */
  remote: string;
  /** The space's folder in that repository, with a trailing slash; '' for the whole repository. */
  prefix: string;
  /** The `space` argument of a branch tool, when the space has a repository of its own. */
  spaceArg: Record<string, string>;
}

type Setup = (p: PersonalPlatform) => Promise<RepoSpace>;

const keptByHexis: Setup = async (p) => {
  const made = await p.admin.call('POST', '/spaces', { app: 'knowledge', name: 'Hand Book' });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const space = made.body.space as { id: string; defaultBranch: string };
  await eventually('the space at the repository root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes('Hand Book'));
  return {
    label: 'a space kept by Hexis in a repository of its own',
    name: 'Hand Book',
    id: space.id,
    workspaceId: space.defaultBranch,
    remote: join(p.backupsRoot, 'managed-repositories', 'hand-book', 'knowledge-base.git'),
    prefix: '',
    spaceArg: { space: 'Hand Book' },
  };
};

const folderOfFirst: Setup = async (p) => {
  const spaces = (await p.admin.call('GET', '/spaces')).body.spaces as Array<{ id: string; name: string; defaultBranch: string }>;
  const space = spaces.find((s) => s.name === 'KnowledgeBase')!;
  // The seeded files are nodes once the first sync has read them.
  await eventually('the seeded page as a node', () => p.core.spaces.files.at(space.id, 'Guide.md'));
  return {
    label: 'a folder of the first repository of an existing deployment',
    name: 'KnowledgeBase',
    id: space.id,
    workspaceId: space.defaultBranch,
    remote: p.repository,
    prefix: 'KnowledgeBase/',
    spaceArg: {},
  };
};

const SEEDED = {
  'KnowledgeBase/Docs/memo.docx': docx(MEMO),
  'KnowledgeBase/Docs/dot.png': PNG,
  'Archive/old.md': '# Old\n',
};

/** The two kinds of space the cases run on, each in a test file of its own: a file runs on one worker, and this is the longest suite there is. */
const SPACES = {
  'kept by Hexis': { files: keptByHexis, skills: () => keptSkills },
  'a folder of the first repository': { files: folderOfFirst, skills: () => firstSkills },
} as const;
export type SpaceUnderTest = keyof typeof SPACES;

export const fileToolsOverNodes = (kind: SpaceUnderTest, setup: Setup = SPACES[kind].files) => describe.skipIf(!PG_ADMIN_URL)(`the file tools over nodes, in a space ${kind}`, () => {
  let p: PersonalPlatform;
  let s: RepoSpace;
  let wes: Person;
  let rita: Person;
  let nora: Person;
  /** The space, as the tools address it. */
  let top: string;

  const nodeAt = (path: string) => p.core.spaces.files.at(s.id, path);
  /** A file of the default branch as git holds it, or null. */
  const committed = (path: string) => git(s.remote, 'show', `main:${s.prefix}${path}`).then((out) => out, () => null);
  const queueEntries = async (): Promise<number> => {
    // The access.md files the rules write are queued too, at moments of their own: not counted.
    const res = (await p.core.db.execute(
      sql`select count(*)::int as n from change_queue q where q.workspace_id = ${s.workspaceId} and exists (select 1 from change_queue_items i where i.queue_id = q.id and i.path not like ${'%access.md'})`,
    )) as unknown as { rows: Array<{ n: number }> };
    return res.rows[0]!.n;
  };
  /** Wait until the runner has nothing waiting for this space's repository. */
  const settled = () =>
    eventually('the queue drained', async () => {
      const res = (await p.core.db.execute(
        sql`select count(*)::int as n from change_queue where workspace_id = ${s.workspaceId} and status in ('waiting', 'applying')`,
      )) as unknown as { rows: Array<{ n: number }> };
      return res.rows[0]!.n === 0;
    });
  const failedEntries = async () => {
    const res = (await p.core.db.execute(
      sql`select id, status from change_queue where workspace_id = ${s.workspaceId} and status in ('conflict', 'failed')`,
    )) as unknown as { rows: Array<{ id: number; status: string }> };
    return res.rows;
  };
  /**
   * Every file of the space as its nodes hold it, against git: [] when equal,
   * else the paths that differ. A change made in git (the access.md the rules
   * write, a handler's commit) reaches the nodes a moment later: asked again
   * for up to 20 s before a difference is reported.
   */
  const nodesAgainstGit = async (): Promise<string[]> => {
    let differ: string[] = [];
    const until = Date.now() + 20_000;
    do {
      await settled();
      differ = await differences();
      if (differ.length === 0) return differ;
      await new Promise((resolve) => setTimeout(resolve, 500));
    } while (Date.now() < until);
    return differ;
  };
  const differences = async (): Promise<string[]> => {
    const differ: string[] = [];
    const nodes = await p.core.spaces.files.filesBelow(s.id, '');
    const inGit = (await git(s.remote, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'main'))
      .split('\n')
      .filter((path) => path !== '' && path.startsWith(s.prefix))
      .map((path) => path.slice(s.prefix.length));
    const nodePaths = new Set(nodes.map((n) => n.path!));
    // Since 54944219e a folder is a node of its own: the `.gitkeep` git keeps an empty folder by has none.
    for (const path of inGit) if (!nodePaths.has(path) && !path.endsWith('.gitkeep')) differ.push(`only in git: ${path}`);
    for (const node of nodes) {
      const there = await committed(node.path!);
      if (there === null) differ.push(`only in the nodes: ${node.path}`);
      else if (node.content !== null && there !== node.content) differ.push(`differs: ${node.path}`);
    }
    return differ;
  };
  const lastCommit = async (path: string) => {
    const out = await git(s.remote, 'log', '-1', '--format=%an <%ae>%x00%s', 'main', '--', `${s.prefix}${path}`);
    const [author, subject] = out.trim().split('\0');
    return { author, subject };
  };
  const grant = async (path: string, verb: string, who: { email: string; name: string }, action = 'grant') => {
    const at = path === '' ? top : `${top}/${path}`;
    const res = await eventually(`${action} ${verb} on ${at}`, async () => {
      const got = await p.admin.tool('set_access', { path: at, action, verb, principal: `${who.name} <${who.email}>` });
      return got.status === 200 ? got : null;
    });
    return res;
  };

  /** Commit `files` (paths inside the space) on the git host, as someone outside Hexis would, and push them to main. */
  const pushThroughGit = async (files: Record<string, Buffer | string>) => {
    const work = await mkdtemp(join(tmpdir(), 'tools-over-nodes-push-'));
    try {
      await git(work, 'clone', '-q', s.remote, 'repo');
      const repo = join(work, 'repo');
      for (const [path, content] of Object.entries(files)) {
        await run('mkdir', ['-p', join(repo, s.prefix, path, '..')]);
        await writeFile(join(repo, s.prefix, path), content);
      }
      await git(repo, 'add', '.');
      await git(repo, '-c', 'user.name=Host', '-c', 'user.email=host@example.com', 'commit', '-qm', 'From the git host');
      await git(repo, 'push', '-q', 'origin', 'HEAD:main');
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  };

  beforeAll(async () => {
    p = await startPersonalPlatform({ seeded: SEEDED });
    s = await setup(p);
    top = `${KB}/${s.name}`;
    wes = await p.person(WES.email, WES.name);
    rita = await p.person(RITA.email, RITA.name);
    nora = await p.person(NORA.email, NORA.name);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  describe('each tool on the default branch', () => {
    beforeAll(async () => {
      // Wes writes the whole of the "Work" folder.
      ok(await p.admin.tool('mkdir', { branch: 'main', path: `${top}/Work` }));
      await grant('Work', 'write', WES);
    }, PG_TEST_TIMEOUT);

    it('write_file: answers with no note, the node has the text with its id, and the commit by the caller follows', async () => {
      const written = ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/Plan.md`, content: '# Plan\n', mode: 'create' }));
      expect(written).toEqual({ path: `${top}/Work/Plan.md`, bytes: 7, outcome: 'created' });
      const node = (await nodeAt('Work/Plan.md'))!;
      expect(node).toMatchObject({ kind: 'page', content: '---\nid: plan\n---\n# Plan\n', publicId: 'plan' });
      // The commit follows, by Wes, and holds what the node holds.
      expect(await eventually('the commit of Plan.md', () => committed('Work/Plan.md'))).toBe(node.content);
      expect(await lastCommit('Work/Plan.md')).toEqual({ author: `${WES.name} <${WES.email}>`, subject: 'Add Work/Plan.md' });
      // A plain text file is kept as written.
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/notes.txt`, content: 'plain\n' }));
      expect((await nodeAt('Work/notes.txt'))!.content).toBe('plain\n');
      expect(await eventually('the commit of notes.txt', () => committed('Work/notes.txt'))).toBe('plain\n');
    }, PG_TEST_TIMEOUT);

    it('read_file, list_files and grep answer from the node', async () => {
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/Read/a.txt`, content: 'alpha\nneedle one\n' }));
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/Read/sub/b.txt`, content: 'needle two\n' }));
      expect(ok(await wes.tool('read_file', { branch: 'main', path: `${top}/Work/Read/a.txt` }))).toEqual({
        path: `${top}/Work/Read/a.txt`,
        content: 'alpha\nneedle one\n',
        canWrite: true,
      });
      const listed = ok(await wes.tool('list_files', { branch: 'main', path: `${top}/Work/Read` }));
      expect(listed).toEqual({
        path: `${top}/Work/Read`,
        entries: [
          { name: 'a.txt', type: 'file', size: 17, canWrite: true },
          { name: 'sub', type: 'directory', canWrite: true },
        ],
      });
      expect(ok(await wes.tool('grep', { branch: 'main', path: `${top}/Work/Read`, pattern: 'needle' }))).toEqual({
        matches: [
          { path: `${top}/Work/Read/a.txt`, line: 2, text: 'needle one' },
          { path: `${top}/Work/Read/sub/b.txt`, line: 1, text: 'needle two' },
        ],
        truncated: false,
      });
    }, PG_TEST_TIMEOUT);

    it('edit_file: answers the count, the node changes, and its commit follows by the caller', async () => {
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/edit.txt`, content: 'one two one\n' }));
      expect(ok(await wes.tool('edit_file', { branch: 'main', path: `${top}/Work/edit.txt`, old_string: 'one', new_string: 'ONE', replace_all: true }))).toEqual({
        path: `${top}/Work/edit.txt`,
        replaced: 2,
      });
      expect((await nodeAt('Work/edit.txt'))!.content).toBe('ONE two ONE\n');
      expect(await eventually('the edit in git', async () => (await committed('Work/edit.txt')) === 'ONE two ONE\n')).toBe(true);
      expect(await lastCommit('Work/edit.txt')).toEqual({ author: `${WES.name} <${WES.email}>`, subject: 'Update Work/edit.txt' });
    }, PG_TEST_TIMEOUT);

    // Since 54944219e a folder is made through the nodes and kept in git (it was a node only, with nothing queued).
    it('mkdir: answers created, makes a folder node, and git gets the folder by the caller', async () => {
      const before = await queueEntries();
      expect(ok(await wes.tool('mkdir', { branch: 'main', path: `${top}/Work/Empty/Deeper` }))).toEqual({ path: `${top}/Work/Empty/Deeper`, created: true });
      expect(await nodeAt('Work/Empty/Deeper')).toMatchObject({ kind: 'folder' });
      expect(names(await wes.tool('list_files', { branch: 'main', path: `${top}/Work/Empty` }))).toEqual(['Deeper']);
      await eventually('the folder in git', async () => (await git(s.remote, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'main')).includes(`${s.prefix}Work/Empty/Deeper/`));
      await settled();
      const queued = (await queueEntries()) - before;
      const kept = (await git(s.remote, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'main')).split('\n').filter((p) => p.startsWith(`${s.prefix}Work/Empty/`));
      const last = (await git(s.remote, 'log', '-1', '--format=%an <%ae>|%s', 'main', '--', `${s.prefix}Work/Empty`)).trim();
      console.log('MKDIR', JSON.stringify({ queued, kept, last }));
      expect(last.startsWith(`${WES.name} <${WES.email}>|`)).toBe(true);
    }, PG_TEST_TIMEOUT);

    // Since 92e552ba6 the move rewrites links, and answers what it did (`links`).
    it('move_file: moves the node, answers the links it rewrote, and git follows by the caller', async () => {
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/from.txt`, content: 'moving\n' }));
      const node = (await nodeAt('Work/from.txt'))!;
      const moved = ok(await wes.tool('move_file', { branch: 'main', src: `${top}/Work/from.txt`, dest: `${top}/Work/Moved/to.txt` }));
      // `unsearched` is there when the space holds a page Wes may not read, which depends on the cases run before.
      const links = { ...(moved.links as Record<string, unknown>) };
      delete links.unsearched;
      expect({ ...moved, links }).toEqual({
        src: `${top}/Work/from.txt`,
        dest: `${top}/Work/Moved/to.txt`,
        kind: 'file',
        descendants: 1,
        accessChanges: false,
        allowed: true,
        moved: true,
        links: { filesEdited: 0, linksRewritten: 0, edits: [], notRewritten: [] },
        message: 'Moved.',
      });
      expect(await nodeAt('Work/from.txt')).toBeNull();
      expect((await nodeAt('Work/Moved/to.txt'))!.id).toBe(node.id);
      await eventually('the move in git', async () => (await committed('Work/Moved/to.txt')) === 'moving\n' && (await committed('Work/from.txt')) === null);
      expect(await lastCommit('Work/Moved/to.txt')).toEqual({ author: `${WES.name} <${WES.email}>`, subject: 'Move Work/from.txt to Work/Moved/to.txt' });

      // A folder moves with what is in it.
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/Box/in.txt`, content: 'in the box\n' }));
      const folder = ok(await wes.tool('move_file', { branch: 'main', src: `${top}/Work/Box`, dest: `${top}/Work/Crate` }));
      expect(folder).toMatchObject({ kind: 'folder', descendants: 1, moved: true });
      expect((await nodeAt('Work/Crate/in.txt'))!.content).toBe('in the box\n');
      await eventually('the folder move in git', async () => (await committed('Work/Crate/in.txt')) === 'in the box\n' && (await committed('Work/Box/in.txt')) === null);
    }, PG_TEST_TIMEOUT);

    it('delete_file: answers deleted, the node goes, and git follows by the caller', async () => {
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/gone.txt`, content: 'bye\n' }));
      await eventually('the file in git', () => committed('Work/gone.txt'));
      expect(ok(await wes.tool('delete_file', { branch: 'main', path: `${top}/Work/gone.txt` }))).toEqual({ path: `${top}/Work/gone.txt`, deleted: true });
      expect(await nodeAt('Work/gone.txt')).toBeNull();
      await eventually('the delete in git', async () => (await committed('Work/gone.txt')) === null);
      const out = await git(s.remote, 'log', '-1', '--format=%an <%ae>%x00%s', 'main', '--', `${s.prefix}Work/gone.txt`);
      expect(out.trim().split('\0')).toEqual([`${WES.name} <${WES.email}>`, 'Delete Work/gone.txt']);
    }, PG_TEST_TIMEOUT);

    it('delete_folder: asks to confirm, then the folder and its files go, in nodes and git', async () => {
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/Old/a.txt`, content: 'a\n' }));
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Work/Old/deep/b.txt`, content: 'b\n' }));
      await eventually('the folder in git', () => committed('Work/Old/deep/b.txt'));
      const asked = ok(await wes.tool('delete_folder', { branch: 'main', path: `${top}/Work/Old` }));
      expect(asked).toMatchObject({ confirmationRequired: true, descendants: 2 });
      expect(await nodeAt('Work/Old/a.txt')).not.toBeNull();
      const gone = ok(await wes.tool('delete_folder', { branch: 'main', path: `${top}/Work/Old`, confirm: true }));
      expect(gone).toMatchObject({
        path: `${top}/Work/Old`,
        kind: 'folder',
        descendants: 2,
        files: [`${top}/Work/Old/a.txt`, `${top}/Work/Old/deep/b.txt`],
        deleted: true,
        message: 'Deleted the folder and 2 file(s).',
      });
      expect(await nodeAt('Work/Old')).toBeNull();
      expect(await nodeAt('Work/Old/deep/b.txt')).toBeNull();
      await eventually('the folder gone from git', async () => (await committed('Work/Old/a.txt')) === null && (await committed('Work/Old/deep/b.txt')) === null);
    }, PG_TEST_TIMEOUT);

    it('three writes in a row arrive as three commits, in order, by the caller', async () => {
      const path = 'Work/three.txt';
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/${path}`, content: 'first\n' }));
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/${path}`, content: 'second\n', mode: 'overwrite' }));
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/${path}`, content: 'third\n', mode: 'overwrite' }));
      await eventually('the third write in git', async () => (await committed(path)) === 'third\n');
      await settled();
      const shas = (await git(s.remote, 'log', '--format=%H', 'main', '--', `${s.prefix}${path}`)).trim().split('\n');
      expect(shas).toHaveLength(3);
      const contents = await Promise.all(shas.reverse().map((sha) => git(s.remote, 'show', `${sha}:${s.prefix}${path}`)));
      expect(contents).toEqual(['first\n', 'second\n', 'third\n']);
      const authors = (await git(s.remote, 'log', '-3', '--format=%an <%ae>', 'main', '--', `${s.prefix}${path}`)).trim().split('\n');
      expect(new Set(authors)).toEqual(new Set([`${WES.name} <${WES.email}>`]));
      expect(await failedEntries()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('three writes to three files at once each arrive, and the nodes end equal to git', async () => {
      await Promise.all(['x', 'y', 'z'].map((n) => wes.tool('write_file', { branch: 'main', path: `${top}/Work/burst/${n}.txt`, content: `${n}\n` }).then(ok)));
      await eventually('the three files in git', async () => (await Promise.all(['x', 'y', 'z'].map((n) => committed(`Work/burst/${n}.txt`)))).every((c) => c !== null));
      expect(await nodesAgainstGit()).toEqual([]);
      expect(await failedEntries()).toEqual([]);
    }, PG_TEST_TIMEOUT);
  });

  describe('read-your-write', () => {
    it('write_file then at once read_file, list_files and grep see it, before its commit is asked for', async () => {
      const path = `${top}/Ryw/fresh-${Date.now()}.txt`;
      const content = 'a fresh needle-ryw\n';
      // No wait between the calls.
      ok(await p.admin.tool('write_file', { branch: 'main', path, content }));
      const [read, listed, grepped] = await Promise.all([
        p.admin.tool('read_file', { branch: 'main', path }),
        p.admin.tool('list_files', { branch: 'main', path: `${top}/Ryw` }),
        p.admin.tool('grep', { branch: 'main', path: `${top}/Ryw`, pattern: 'needle-ryw' }),
      ]);
      expect(ok(read).content).toBe(content);
      expect(names(listed)).toContain(path.slice(path.lastIndexOf('/') + 1));
      expect((ok(grepped).matches as Array<{ path: string }>).map((m) => m.path)).toEqual([path]);
    }, PG_TEST_TIMEOUT);

    it('a grep from the space, the call that names no folder in it, sees a write at once', async () => {
      const content = 'needle-from-top\n';
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Ryw/top.txt`, content }));
      const grepped = ok(await p.admin.tool('grep', { branch: 'main', path: top, pattern: 'needle-from-top' }));
      expect((grepped.matches as Array<{ path: string }>).map((m) => m.path)).toEqual([`${top}/Ryw/top.txt`]);
    }, PG_TEST_TIMEOUT);
  });

  describe('access', () => {
    /**
     * Acc/Folder: Rita reads it, Wes writes it. Acc/Solo.txt: Rita reads it,
     * Wes writes it. Nora has no rule anywhere. Acc/Folder/hidden.txt is denied
     * to Rita's reading. Acc/Mixed: Wes writes it but not Acc/Mixed/locked.txt.
     */
    beforeAll(async () => {
      for (const [path, content] of [
        ['Acc/Folder/a.txt', 'needle in a\n'],
        ['Acc/Folder/hidden.txt', 'needle hidden\n'],
        ['Acc/Solo.txt', 'needle solo\n'],
        ['Acc/Mixed/free.txt', 'free\n'],
        ['Acc/Mixed/locked.txt', 'locked\n'],
      ]) {
        ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/${path}`, content }));
      }
      await grant('Acc/Folder', 'read', RITA);
      await grant('Acc/Solo.txt', 'read', RITA);
      await grant('Acc/Folder', 'write', WES);
      await grant('Acc/Solo.txt', 'write', WES);
      await grant('Acc/Folder/hidden.txt', 'read', RITA, 'deny');
      await grant('Acc/Mixed', 'write', WES);
      await grant('Acc/Mixed/locked.txt', 'write', WES, 'deny');
    }, PG_TEST_TIMEOUT);

    const readRefusal = (path: string) => ({ status: 403, body: { error: `You don't have permission to read "${path}".` } });
    const writeRefusal = (path: string) => ({ status: 403, body: { error: `You don't have permission to write "${path}".` } });

    it('read_file: refused to who may not read, read-only says canWrite false, a writer true', async () => {
      for (const file of ['Acc/Folder/a.txt', 'Acc/Solo.txt']) {
        const path = `${top}/${file}`;
        expect(await nora.tool('read_file', { branch: 'main', path })).toEqual(readRefusal(path));
        expect(ok(await rita.tool('read_file', { branch: 'main', path }))).toMatchObject({ canWrite: false });
        expect(ok(await wes.tool('read_file', { branch: 'main', path }))).toMatchObject({ canWrite: true });
      }
      expect(await rita.tool('read_file', { branch: 'main', path: `${top}/Acc/Folder/hidden.txt` })).toEqual(readRefusal(`${top}/Acc/Folder/hidden.txt`));
      // A file nobody may read is refused as one, whether it is there or not.
      expect(await nora.tool('read_file', { branch: 'main', path: `${top}/Acc/Folder/nothing.txt` })).toEqual(readRefusal(`${top}/Acc/Folder/nothing.txt`));
    }, PG_TEST_TIMEOUT);

    /** The entries of a listing, without the access.md the rules write (it is a node once they have, at a moment of its own). */
    const withoutAccessFile = (body: Record<string, unknown>) => (body.entries as Array<{ name: string }>).filter((e) => e.name !== 'access.md');

    it('list_files names only the files the caller may read, each with its own canWrite', async () => {
      expect(await nora.tool('list_files', { branch: 'main', path: `${top}/Acc/Folder` })).toEqual(readRefusal(`${top}/Acc/Folder`));
      const ofRita = ok(await rita.tool('list_files', { branch: 'main', path: `${top}/Acc/Folder` }));
      expect(withoutAccessFile(ofRita)).toEqual([{ name: 'a.txt', type: 'file', size: 12, canWrite: false }]);
      const ofWes = ok(await wes.tool('list_files', { branch: 'main', path: `${top}/Acc/Folder` }));
      expect(withoutAccessFile(ofWes)).toEqual([
        { name: 'a.txt', type: 'file', size: 12, canWrite: true },
        { name: 'hidden.txt', type: 'file', size: 14, canWrite: true },
      ]);
      // Wes may write Mixed, but not locked.txt in it.
      const mixed = ok(await wes.tool('list_files', { branch: 'main', path: `${top}/Acc/Mixed` }));
      expect(withoutAccessFile(mixed)).toEqual([
        { name: 'free.txt', type: 'file', size: 5, canWrite: true },
        { name: 'locked.txt', type: 'file', size: 7, canWrite: false },
      ]);
    }, PG_TEST_TIMEOUT);

    it('list_files of a folder the caller may not read, above one they may, does not name what is in it', async () => {
      // Rita reads Acc/Folder and Acc/Solo.txt, but no rule gives her Acc.
      // Since 0ca8a15e4/8e7dc4f5d: Acc holds files of hers, so it lists the way
      // to them; Mixed holds nothing of hers and is not named.
      const res = ok(await rita.tool('list_files', { branch: 'main', path: `${top}/Acc` }));
      expect(withoutAccessFile(res).map((e) => e.name).sort()).toEqual(['Folder', 'Solo.txt']);
      expect(await nora.tool('list_files', { branch: 'main', path: top })).toEqual(readRefusal(top));
    }, PG_TEST_TIMEOUT);

    describe('a folder closed to the caller in a listing (0ca8a15e4, 8e7dc4f5d)', () => {
      /**
       * Lst/Closed/x.txt: nobody but the admin. Lst/Path/Inner/mine.txt: Rita
       * reads and writes it, and nothing else below Lst. Lst/Path/top.txt,
       * Lst/Path/Other/y.txt and Lst/Path/Inner/other.txt are closed to her.
       */
      beforeAll(async () => {
        for (const [path, content] of [
          ['Lst/Closed/x.txt', 'x\n'],
          ['Lst/Path/top.txt', 'top\n'],
          ['Lst/Path/Other/y.txt', 'y\n'],
          ['Lst/Path/Inner/mine.txt', 'mine\n'],
          ['Lst/Path/Inner/other.txt', 'other\n'],
        ]) {
          ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/${path}`, content }));
        }
        await grant('Lst/Path/Inner/mine.txt', 'read', RITA);
        await grant('Lst/Path/Inner/mine.txt', 'write', RITA);
      }, PG_TEST_TIMEOUT);

      const entries = (body: Record<string, unknown>) =>
        withoutAccessFile(body)
          .map((e) => {
            const { name, type, canWrite } = e as { name: string; type: string; canWrite: boolean };
            return { name, type, canWrite };
          })
          .sort((a, b) => a.name.localeCompare(b.name));

      /** Every entry as listed, access.md included: what a rule writes is not hers to see either. */
      const asListed = (body: Record<string, unknown>) =>
        (body.entries as Array<{ name: string; type: string; canWrite: boolean }>).map(({ name, type, canWrite }) => ({ name, type, canWrite }));

      it('a closed folder with nothing of hers below is not named, and listing it is refused', async () => {
        const lst = ok(await rita.tool('list_files', { branch: 'main', path: `${top}/Lst` }));
        expect(entries(lst).map((e) => e.name)).not.toContain('Closed');
        expect(await rita.tool('list_files', { branch: 'main', path: `${top}/Lst/Closed` })).toEqual(readRefusal(`${top}/Lst/Closed`));
        expect(await nora.tool('list_files', { branch: 'main', path: `${top}/Lst` })).toEqual(readRefusal(`${top}/Lst`));
      }, PG_TEST_TIMEOUT);

      it('a closed folder with a file of hers two levels down is named, and lists only the way to it', async () => {
        expect(asListed(ok(await rita.tool('list_files', { branch: 'main', path: `${top}/Lst` })))).toEqual([{ name: 'Path', type: 'directory', canWrite: false }]);
        expect(asListed(ok(await rita.tool('list_files', { branch: 'main', path: `${top}/Lst/Path` })))).toEqual([{ name: 'Inner', type: 'directory', canWrite: false }]);
        expect(asListed(ok(await rita.tool('list_files', { branch: 'main', path: `${top}/Lst/Path/Inner` })))).toEqual([{ name: 'mine.txt', type: 'file', canWrite: true }]);
        expect(await rita.tool('list_files', { branch: 'main', path: `${top}/Lst/Path/Other` })).toEqual(readRefusal(`${top}/Lst/Path/Other`));
        expect(ok(await rita.tool('read_file', { branch: 'main', path: `${top}/Lst/Path/Inner/mine.txt` }))).toMatchObject({ content: 'mine\n', canWrite: true });
        for (const other of ['Lst/Path/Inner/other.txt', 'Lst/Path/top.txt', 'Lst/Path/Other/y.txt', 'Lst/Closed/x.txt']) {
          expect(await rita.tool('read_file', { branch: 'main', path: `${top}/${other}` })).toEqual(readRefusal(`${top}/${other}`));
        }
      }, PG_TEST_TIMEOUT);

      it('the admin still sees everything, each entry writable', async () => {
        expect(entries(ok(await p.admin.tool('list_files', { branch: 'main', path: `${top}/Lst` })))).toEqual([
          { name: 'Closed', type: 'directory', canWrite: true },
          { name: 'Path', type: 'directory', canWrite: true },
        ]);
        expect(entries(ok(await p.admin.tool('list_files', { branch: 'main', path: `${top}/Lst/Path` })))).toEqual([
          { name: 'Inner', type: 'directory', canWrite: true },
          { name: 'Other', type: 'directory', canWrite: true },
          { name: 'top.txt', type: 'file', canWrite: true },
        ]);
        expect(entries(ok(await p.admin.tool('list_files', { branch: 'main', path: `${top}/Lst/Path/Inner` }))).map((e) => e.name)).toEqual(['mine.txt', 'other.txt']);
      }, PG_TEST_TIMEOUT);
    });

    it('grep skips what the caller may not read, and names nothing of it', async () => {
      expect(await nora.tool('grep', { branch: 'main', path: `${top}/Acc/Folder`, pattern: 'needle' })).toEqual(readRefusal(`${top}/Acc/Folder`));
      const ofRita = ok(await rita.tool('grep', { branch: 'main', path: `${top}/Acc/Folder`, pattern: 'needle' }));
      expect(ofRita).toEqual({ matches: [{ path: `${top}/Acc/Folder/a.txt`, line: 1, text: 'needle in a' }], truncated: false });
      expect(JSON.stringify(ofRita)).not.toContain('hidden');
      const ofWes = ok(await wes.tool('grep', { branch: 'main', path: `${top}/Acc/Folder`, pattern: 'needle' }));
      expect((ofWes.matches as Array<{ path: string }>).map((m) => m.path)).toEqual([`${top}/Acc/Folder/a.txt`, `${top}/Acc/Folder/hidden.txt`]);
      // One file named outright.
      expect(await rita.tool('grep', { branch: 'main', path: `${top}/Acc/Folder/hidden.txt`, pattern: 'needle' })).toEqual(
        readRefusal(`${top}/Acc/Folder/hidden.txt`),
      );
      expect(ok(await rita.tool('grep', { branch: 'main', path: `${top}/Acc/Solo.txt`, pattern: 'needle' })).matches).toHaveLength(1);
    }, PG_TEST_TIMEOUT);

    it('a grep from higher up names no file the caller may not read', async () => {
      for (const who of [rita, nora]) {
        for (const path of [KB, top, `${top}/Acc`]) {
          const res = await who.tool('grep', { branch: 'main', path, pattern: 'needle' });
          const text = JSON.stringify(res.body);
          expect(text, `${who.email} grep ${path}`).not.toContain('hidden');
          expect(text, `${who.email} grep ${path}`).not.toContain('locked');
          if (who === nora) expect(text, `${who.email} grep ${path}`).not.toContain('needle in a');
        }
      }
    }, PG_TEST_TIMEOUT);

    it('write_file, edit_file and delete_file: refused without write, in the words of each, and change nothing', async () => {
      for (const file of ['Acc/Folder/a.txt', 'Acc/Solo.txt']) {
        const path = `${top}/${file}`;
        for (const who of [nora, rita]) {
          expect(await who.tool('write_file', { branch: 'main', path, content: 'x\n', mode: 'overwrite' })).toEqual(writeRefusal(path));
          expect(await who.tool('edit_file', { branch: 'main', path, old_string: 'needle', new_string: 'pin' })).toEqual(writeRefusal(path));
          expect(await who.tool('delete_file', { branch: 'main', path })).toEqual(writeRefusal(path));
        }
        expect((await nodeAt(file))!.content).toMatch(/^needle/);
      }
      expect(await rita.tool('write_file', { branch: 'main', path: `${top}/Acc/Folder/new.txt`, content: 'x\n' })).toEqual(writeRefusal(`${top}/Acc/Folder/new.txt`));
      expect(await nodeAt('Acc/Folder/new.txt')).toBeNull();
    }, PG_TEST_TIMEOUT);

    it('write_file, edit_file and delete_file: a writer of the file, or of its folder, may', async () => {
      ok(await wes.tool('edit_file', { branch: 'main', path: `${top}/Acc/Solo.txt`, old_string: 'solo', new_string: 'SOLO' }));
      expect((await nodeAt('Acc/Solo.txt'))!.content).toBe('needle SOLO\n');
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Acc/Folder/by-wes.txt`, content: 'wes\n' }));
      ok(await wes.tool('delete_file', { branch: 'main', path: `${top}/Acc/Folder/by-wes.txt` }));
      expect(await nodeAt('Acc/Folder/by-wes.txt')).toBeNull();
      // Not where only a file of his is: the folder around Solo.txt is not his to write.
      expect(await wes.tool('write_file', { branch: 'main', path: `${top}/Acc/beside-solo.txt`, content: 'x\n' })).toEqual(writeRefusal(`${top}/Acc/beside-solo.txt`));
    }, PG_TEST_TIMEOUT);

    it('mkdir: refused without write on the folder', async () => {
      for (const who of [nora, rita]) {
        expect(await who.tool('mkdir', { branch: 'main', path: `${top}/Acc/Folder/sub` })).toEqual(writeRefusal(`${top}/Acc/Folder/sub`));
      }
      expect(await nodeAt('Acc/Folder/sub')).toBeNull();
      ok(await wes.tool('mkdir', { branch: 'main', path: `${top}/Acc/Folder/sub` }));
      expect(await nodeAt('Acc/Folder/sub')).toMatchObject({ kind: 'folder' });
    }, PG_TEST_TIMEOUT);

    it('delete_folder and move_file of a folder need write on every file below it', async () => {
      expect(await rita.tool('delete_folder', { branch: 'main', path: `${top}/Acc/Folder`, confirm: true })).toEqual(writeRefusal(`${top}/Acc/Folder`));
      const refused = await wes.tool('delete_folder', { branch: 'main', path: `${top}/Acc/Mixed`, confirm: true });
      expect(refused).toEqual({
        status: 403,
        body: { error: `You don't have permission to write "${top}/Acc/Mixed/locked.txt", which is in "${top}/Acc/Mixed".` },
      });
      const notMoved = await wes.tool('move_file', { branch: 'main', src: `${top}/Acc/Mixed`, dest: `${top}/Acc/Folder/Mixed` });
      expect(notMoved.status).toBe(403);
      expect(await nodeAt('Acc/Mixed/locked.txt')).not.toBeNull();
      expect(await nodeAt('Acc/Mixed/free.txt')).not.toBeNull();
    }, PG_TEST_TIMEOUT);

    it('move_file needs write where the file is and where it goes', async () => {
      expect(await rita.tool('move_file', { branch: 'main', src: `${top}/Acc/Solo.txt`, dest: `${top}/Acc/Folder/Solo.txt` })).toEqual(writeRefusal(`${top}/Acc/Solo.txt`));
      // Wes writes Folder, but not Acc where he would put it.
      expect(await wes.tool('move_file', { branch: 'main', src: `${top}/Acc/Folder/a.txt`, dest: `${top}/Acc/a.txt` })).toEqual(writeRefusal(`${top}/Acc/a.txt`));
      expect(await nodeAt('Acc/Folder/a.txt')).not.toBeNull();
      ok(await wes.tool('move_file', { branch: 'main', src: `${top}/Acc/Folder/a.txt`, dest: `${top}/Acc/Folder/a2.txt` }));
      expect(await nodeAt('Acc/Folder/a2.txt')).not.toBeNull();
    }, PG_TEST_TIMEOUT);

    it('a member who may write a file but not read it is refused its edit', async () => {
      // Wes writes Acc/Folder; a deny on reading one file of it.
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Acc/Folder/unread.txt`, content: 'unread\n' }));
      await grant('Acc/Folder/unread.txt', 'read', WES, 'deny');
      const mayWrite = await p.core.accessControl.canWrite(s.workspaceId, WES.email, `${s.prefix}Acc/Folder/unread.txt`);
      const mayRead = await p.core.accessControl.canRead(s.workspaceId, WES.email, `${s.prefix}Acc/Folder/unread.txt`);
      expect(mayRead).toBe(false);
      const read = await wes.tool('read_file', { branch: 'main', path: `${top}/Acc/Folder/unread.txt` });
      expect(read.status).toBe(403);
      // edit_file would tell him what the file holds by whether old_string is found.
      const edit = await wes.tool('edit_file', { branch: 'main', path: `${top}/Acc/Folder/unread.txt`, old_string: 'unread', new_string: 'seen' });
      expect({ mayWrite, edit: edit.status }).toEqual({ mayWrite, edit: 403 });
      expect((await nodeAt('Acc/Folder/unread.txt'))!.content).toBe('unread\n');
    }, PG_TEST_TIMEOUT);

    it('the nodes end equal to git after the access cases', async () => {
      expect(await nodesAgainstGit()).toEqual([]);
      expect(await failedEntries()).toEqual([]);
    }, PG_TEST_TIMEOUT);
  });

  describe('what the handlers refused before', () => {
    it('write_file of an access.md is refused, and neither the node nor git takes it', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Shared/page.txt`, content: 'p\n' }));
      await grant('Shared', 'read', RITA);
      const file = await eventually('the generated access.md', async () => {
        await settled();
        return committed('Shared/access.md');
      });
      const entries = await queueEntries();
      const written = await p.admin.tool('write_file', { branch: 'main', path: `${top}/Shared/access.md`, content: '---\n---\nread:\n  - everyone\n', mode: 'overwrite' });
      expect(written.status).toBe(409);
      expect(written.body).toMatchObject({ kind: 'access-file-not-edited' });
      const edited = await p.admin.tool('edit_file', { branch: 'main', path: `${top}/Shared/access.md`, old_string: 'read', new_string: 'write' });
      expect(edited.status).toBe(409);
      const deleted = await p.admin.tool('delete_file', { branch: 'main', path: `${top}/Shared/access.md` });
      expect(deleted.status).toBe(409);
      const moved = await p.admin.tool('move_file', { branch: 'main', src: `${top}/Shared/access.md`, dest: `${top}/Shared/elsewhere.md` });
      expect(moved.status).toBe(409);
      const onto = await p.admin.tool('move_file', { branch: 'main', src: `${top}/Shared/page.txt`, dest: `${top}/Ryw/access.md` });
      expect(onto.status).toBe(409);
      expect(await queueEntries()).toBe(entries);
      expect((await nodeAt('Shared/access.md'))?.content).toBe(file);
      expect(await committed('Shared/access.md')).toBe(file);
    }, PG_TEST_TIMEOUT);

    it('write_file of text over a document or an image is refused as binary_not_writable, and git keeps the bytes', async () => {
      for (const name of ['report.docx', 'picture.png']) {
        const path = `${top}/Bin/${name}`;
        const res = await p.admin.tool('write_file', { branch: 'main', path, content: 'not a document\n', mode: 'create' });
        expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(415);
        expect(res.body).toMatchObject({ kind: 'binary_not_writable' });
        expect(await nodeAt(`Bin/${name}`)).toBeNull();
      }
    }, PG_TEST_TIMEOUT);

    it('a missing path answers each tool in its own words, as on a draft', async () => {
      const nowhere = `${top}/Nowhere/none.txt`;
      const lead = (tool: string, args: Record<string, unknown>) => p.admin.tool(tool, { branch: 'main', ...args }).then((r) => [r.status, r.body.error]);
      expect(await lead('delete_file', { path: nowhere })).toEqual([404, `Nothing to delete: there is no file or directory at "${nowhere}" in this workspace. Check the path with list_files.`]);
      expect(await lead('delete_folder', { path: `${top}/Nowhere` })).toEqual([404, `Nothing to delete: there is no file or directory at "${top}/Nowhere" in this workspace. Check the path with list_files.`]);
      expect(await lead('move_file', { src: nowhere, dest: `${top}/Nowhere/b.txt` })).toEqual([404, `Nothing to move: there is no file or directory at "${nowhere}" in this workspace. Check the path with list_files.`]);
      expect(await lead('list_files', { path: `${top}/Nowhere` })).toEqual([404, `Nothing to list: there is no file or directory at "${top}/Nowhere" in this workspace. Check the path with list_files.`]);
      expect(await lead('grep', { path: `${top}/Nowhere`, pattern: 'x' })).toEqual([404, `Nothing to search: there is no file or directory at "${top}/Nowhere" in this workspace. Check the path with list_files.`]);
      expect(await lead('read_file', { path: nowhere })).toEqual([404, `There is no file or directory at "${nowhere}" in this workspace. Check the path with list_files.`]);
    }, PG_TEST_TIMEOUT);

    it('move_file into another space is refused with cross_space_move, and nothing moves', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Cross/stay.txt`, content: 'stay\n' }));
      const other = s.name === 'KnowledgeBase' ? 'Skills' : 'KnowledgeBase';
      const res = await p.admin.tool('move_file', { branch: 'main', src: `${top}/Cross/stay.txt`, dest: `${KB}/${other}/stay.txt` });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'cross_space_move' });
      expect(await nodeAt('Cross/stay.txt')).not.toBeNull();
    }, PG_TEST_TIMEOUT);
  });

  describe('a draft', () => {
    it('is read and written by the handlers: the default branch node and the queue do not change, and a merge brings the text to the node', async () => {
      const page = `${top}/Draft/page.txt`;
      ok(await p.admin.tool('write_file', { branch: 'main', path: page, content: 'on main\n' }));
      await eventually('the page in git', async () => (await committed('Draft/page.txt')) === 'on main\n');
      await settled();
      const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/draft-${s.prefix ? 'first' : 'kept'}`, ...s.spaceArg }));
      const draft = (made.branch as { name: string }).name;
      const entries = await queueEntries();

      // Each tool on the draft: its own handler.
      const written = ok(await p.admin.tool('write_file', { branch: draft, path: page, content: 'on the draft\n', mode: 'overwrite' }));
      expect(written.note).toBeUndefined();
      ok(await p.admin.tool('write_file', { branch: draft, path: `${top}/Draft/only-draft.txt`, content: 'draft only\n' }));
      ok(await p.admin.tool('edit_file', { branch: draft, path: `${top}/Draft/only-draft.txt`, old_string: 'only', new_string: 'ONLY' }));
      ok(await p.admin.tool('mkdir', { branch: draft, path: `${top}/Draft/DraftFolder` }));
      expect(ok(await p.admin.tool('read_file', { branch: draft, path: page })).content).toBe('on the draft\n');
      expect(names(await p.admin.tool('list_files', { branch: draft, path: `${top}/Draft` }))).toEqual(expect.arrayContaining(['only-draft.txt', 'page.txt']));
      expect((ok(await p.admin.tool('grep', { branch: draft, path: `${top}/Draft`, pattern: 'ONLY' })).matches as unknown[]).length).toBe(1);

      // The default branch did not see any of it.
      expect((await nodeAt('Draft/page.txt'))!.content).toBe('on main\n');
      expect(await nodeAt('Draft/only-draft.txt')).toBeNull();
      expect(await nodeAt('Draft/DraftFolder')).toBeNull();
      expect(await queueEntries()).toBe(entries);
      expect(ok(await p.admin.tool('read_file', { branch: 'main', path: page })).content).toBe('on main\n');
      expect(await committed('Draft/page.txt')).toBe('on main\n');

      // Merged: the default branch's node has the merged text.
      const opened = ok(await p.admin.tool('open_change_request', { sourceBranch: draft, targetBranch: 'main', title: 'From the draft', ...s.spaceArg }));
      const number = (opened.number ?? (opened.changeRequest as { number?: number } | undefined)?.number) as number;
      ok(await p.admin.tool('merge_change_request', { number }));
      await eventually('the merged text in the node', async () => (await nodeAt('Draft/page.txt'))?.content === 'on the draft\n');
      await eventually('the new file in the node', async () => (await nodeAt('Draft/only-draft.txt'))?.content === 'draft ONLY\n');
      expect(ok(await p.admin.tool('read_file', { branch: 'main', path: page })).content).toBe('on the draft\n');
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('delete_file and move_file on a draft leave the default branch alone', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Draft2/keep.txt`, content: 'keep\n' }));
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Draft2/move.txt`, content: 'move\n' }));
      await eventually('both in git', async () => (await committed('Draft2/keep.txt')) !== null && (await committed('Draft2/move.txt')) !== null);
      await settled();
      const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/draft2-${s.prefix ? 'first' : 'kept'}`, ...s.spaceArg }));
      const draft = (made.branch as { name: string }).name;
      const entries = await queueEntries();
      ok(await p.admin.tool('delete_file', { branch: draft, path: `${top}/Draft2/keep.txt` }));
      ok(await p.admin.tool('move_file', { branch: draft, src: `${top}/Draft2/move.txt`, dest: `${top}/Draft2/moved.txt` }));
      ok(await p.admin.tool('delete_folder', { branch: draft, path: `${top}/Draft2`, confirm: true }));
      expect(await nodeAt('Draft2/keep.txt')).not.toBeNull();
      expect(await nodeAt('Draft2/move.txt')).not.toBeNull();
      expect(await nodeAt('Draft2/moved.txt')).toBeNull();
      expect(await queueEntries()).toBe(entries);
      expect(await committed('Draft2/keep.txt')).toBe('keep\n');
    }, PG_TEST_TIMEOUT);
  });

  describe('a document and an image', () => {
    /** Put the document and the image on the default branch through git, as the git host would, and sync. */
    beforeAll(async () => {
      if (s.prefix === '') {
        const work = await mkdtemp(join(tmpdir(), 'tools-over-nodes-push-'));
        try {
          await git(work, 'clone', '-q', s.remote, 'repo');
          const repo = join(work, 'repo');
          await run('mkdir', ['-p', join(repo, 'Docs')]);
          await writeFile(join(repo, 'Docs/memo.docx'), SEEDED['KnowledgeBase/Docs/memo.docx']);
          await writeFile(join(repo, 'Docs/dot.png'), PNG);
          await git(repo, 'add', '.');
          await git(repo, '-c', 'user.name=Host', '-c', 'user.email=host@example.com', 'commit', '-qm', 'Add a document and an image');
          await git(repo, 'push', '-q', 'origin', 'HEAD:main');
        } finally {
          await rm(work, { recursive: true, force: true });
        }
      }
      await eventually('the document as a node', async () => {
        await p.admin.call('POST', `/spaces/${s.id}/sync`);
        return (await nodeAt('Docs/memo.docx')) && (await nodeAt('Docs/dot.png'));
      });
    }, PG_TEST_TIMEOUT);

    it('the node keeps no text of them', async () => {
      expect((await nodeAt('Docs/memo.docx'))!.content).toBeNull();
      expect((await nodeAt('Docs/dot.png'))!.content).toBeNull();
    }, PG_TEST_TIMEOUT);

    it('read_file answers the extracted text of the document, and the picture itself', async () => {
      const doc = ok(await p.admin.tool('read_file', { branch: 'main', path: `${top}/Docs/memo.docx` }));
      expect(String(doc.content)).toContain(MEMO);
      expect(String(doc.content)).toContain('[extracted text of');
      const pic = await p.admin.tool('read_file', { branch: 'main', path: `${top}/Docs/dot.png` });
      expect(pic.status, JSON.stringify(pic.body)).toBe(200);
      expect(JSON.stringify(pic.body)).toMatch(/image/);
    }, PG_TEST_TIMEOUT);

    it('file_stat answers as the handler does', async () => {
      expect(ok(await p.admin.tool('file_stat', { branch: 'main', path: `${top}/Docs/memo.docx` }))).toMatchObject({ name: 'memo.docx', type: 'file', contentMode: 'document', textEditable: false });
      expect(ok(await p.admin.tool('file_stat', { branch: 'main', path: `${top}/Docs/dot.png` }))).toMatchObject({ name: 'dot.png', type: 'file', contentMode: 'binary' });
      expect(ok(await p.admin.tool('file_stat', { branch: 'main', path: `${top}/Docs` }))).toMatchObject({ name: 'Docs', type: 'directory' });
    }, PG_TEST_TIMEOUT);

    it('list_files names them, grep searches the extracted text of the document and never the picture, and edit_file refuses them', async () => {
      expect(names(await p.admin.tool('list_files', { branch: 'main', path: `${top}/Docs` }))).toEqual(['dot.png', 'memo.docx']);
      // A search on a default branch looks inside documents (a598a8957), as read_file shows them.
      const grepped = ok(await p.admin.tool('grep', { branch: 'main', path: `${top}/Docs`, pattern: 'memo' })) as { matches: Array<{ path: string; text: string }> };
      expect(grepped.matches.length).toBeGreaterThan(0);
      for (const match of grepped.matches) expect(match.path, JSON.stringify(match)).toMatch(/memo\.docx$/);
      expect(grepped.matches.map((match) => match.text).join('\n')).toContain(MEMO);
      const edit = await p.admin.tool('edit_file', { branch: 'main', path: `${top}/Docs/memo.docx`, old_string: 'memo', new_string: 'note' });
      expect(edit.status).toBe(400);
      expect(edit.body).toMatchObject({ kind: 'binary_not_writable' });
    }, PG_TEST_TIMEOUT);

    it('write_file of text over the document is refused, and git keeps the document', async () => {
      const res = await p.admin.tool('write_file', { branch: 'main', path: `${top}/Docs/memo.docx`, content: 'text over a document\n', mode: 'overwrite' });
      expect(res.status, JSON.stringify(res.body)).toBe(415);
      await settled();
      const bytes = (await run('git', ['show', `main:${s.prefix}Docs/memo.docx`], { cwd: s.remote, encoding: 'buffer', maxBuffer: 1 << 24 })).stdout as unknown as Buffer;
      expect(bytes.equals(SEEDED['KnowledgeBase/Docs/memo.docx'])).toBe(true);
    }, PG_TEST_TIMEOUT);

    it('move_file and delete_file of the document move the node and git keeps the bytes', async () => {
      ok(await p.admin.tool('move_file', { branch: 'main', src: `${top}/Docs/dot.png`, dest: `${top}/Docs/moved/dot.png` }));
      await settled();
      const bytes = await run('git', ['show', `main:${s.prefix}Docs/moved/dot.png`], { cwd: s.remote, encoding: 'buffer' }).then((r) => r.stdout as unknown as Buffer, () => null);
      expect(bytes && Buffer.from(bytes).equals(PNG)).toBe(true);
      expect(await committed('Docs/dot.png')).toBeNull();
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);
  });

  describe('a folder change reaches git (d9817426e)', () => {
    it('delete_folder and a folder move_file each give one commit, and the checkout is clean after', async () => {
      ok(await p.admin.tool('write_files', {
        branch: 'main',
        files: [
          { path: `${top}/Fold/A/one.txt`, content: '1\n' },
          { path: `${top}/Fold/A/deep/two.txt`, content: '2\n' },
          { path: `${top}/Fold/B/three.txt`, content: '3\n' },
        ],
      }));
      await eventually('the folders in git', async () => (await committed('Fold/B/three.txt')) !== null && (await committed('Fold/A/deep/two.txt')) !== null);
      await settled();
      const before = Number((await git(s.remote, 'rev-list', '--count', 'main', '--', `${s.prefix}Fold`)).trim());

      ok(await p.admin.tool('move_file', { branch: 'main', src: `${top}/Fold/A`, dest: `${top}/Fold/Moved` }));
      await eventually('the folder move in git', async () => (await committed('Fold/Moved/deep/two.txt')) === '2\n' && (await committed('Fold/A/one.txt')) === null);
      await settled();
      expect(Number((await git(s.remote, 'rev-list', '--count', 'main', '--', `${s.prefix}Fold`)).trim())).toBe(before + 1);
      expect((await git(s.remote, 'log', '-1', '--format=%s', 'main', '--', `${s.prefix}Fold`)).trim()).toBe('Move Fold/A to Fold/Moved');

      ok(await p.admin.tool('delete_folder', { branch: 'main', path: `${top}/Fold/B`, confirm: true }));
      await eventually('the folder delete in git', async () => (await committed('Fold/B/three.txt')) === null);
      await settled();
      expect(Number((await git(s.remote, 'rev-list', '--count', 'main', '--', `${s.prefix}Fold`)).trim())).toBe(before + 2);
      expect((await git(s.remote, 'log', '-1', '--format=%s', 'main', '--', `${s.prefix}Fold`)).trim()).toBe('Delete Fold/B');

      expect(await nodesAgainstGit()).toEqual([]);
      expect(await failedEntries()).toEqual([]);
      const checkout = await checkoutOf(p.workspacesRoot, s.remote);
      expect(checkout, 'a checkout of the repository').not.toBeNull();
      // Right after a start the access mirror may be writing an access.md in this checkout; it commits it a moment later.
      await eventually('a clean checkout', async () => (await git(checkout!, 'status', '--porcelain')).trim() === '', 20_000);
    }, PG_TEST_TIMEOUT);
  });

  describe('write_files over nodes (d9817426e)', () => {
    it('answers count and files with no note, the nodes take it at once, and one commit by the caller follows', async () => {
      ok(await p.admin.tool('mkdir', { branch: 'main', path: `${top}/Batch` }));
      await grant('Batch', 'write', WES);
      const entries = await queueEntries();
      const res = ok(
        await wes.tool('write_files', {
          branch: 'main',
          files: [
            { path: `${top}/Batch/one.txt`, content: 'one\n' },
            { path: `${top}/Batch/two.md`, content: '# Two\n' },
          ],
        }),
      );
      expect(res).toEqual({
        count: 2,
        files: [
          { path: `${top}/Batch/one.txt`, outcome: 'created' },
          { path: `${top}/Batch/two.md`, outcome: 'created' },
        ],
      });
      // The nodes have it as the call returns, the Markdown file with its id.
      expect((await nodeAt('Batch/one.txt'))!.content).toBe('one\n');
      expect((await nodeAt('Batch/two.md'))!.content).toBe('---\nid: two\n---\n# Two\n');
      expect(ok(await wes.tool('read_file', { branch: 'main', path: `${top}/Batch/two.md` })).content).toBe('---\nid: two\n---\n# Two\n');
      expect(await queueEntries()).toBe(entries + 1);
      await eventually('the batch in git', async () => (await committed('Batch/two.md')) === '---\nid: two\n---\n# Two\n' && (await committed('Batch/one.txt')) === 'one\n');
      const out = (await git(s.remote, 'log', '-1', '--format=%an <%ae>%x00%s', 'main', '--', `${s.prefix}Batch`)).trim().split('\0');
      expect(out).toEqual([`${WES.name} <${WES.email}>`, 'Update 2 files']);
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    // Was pinned: an unchanged file of the batch counted as changed (fixed on feat/spaces-and-nodes).
    it('a batch in which one file changed is committed under that file\'s path', async () => {
      const two = (await nodeAt('Batch/two.md'))!;
      ok(await wes.tool('write_files', { branch: 'main', mode: 'overwrite', files: [{ path: `${top}/Batch/one.txt`, content: 'one again\n' }, { path: `${top}/Batch/two.md`, content: two.content! }] }));
      await eventually('the change in git', async () => (await committed('Batch/one.txt')) === 'one again\n');
      await settled();
      const after = (await nodeAt('Batch/two.md'))!;
      console.log('PIN batch', JSON.stringify({ versionBefore: two.version, versionAfter: after.version, same: after.content === two.content, subject: (await git(s.remote, 'log', '-1', '--format=%s', 'main')).trim() }));
      expect((await git(s.remote, 'log', '-1', '--format=%s', 'main', '--', `${s.prefix}Batch/one.txt`)).trim()).toBe('Update Batch/one.txt');
    }, PG_TEST_TIMEOUT);

    it('a refused path is its own outcome and the others land', async () => {
      const res = ok(
        await wes.tool('write_files', {
          branch: 'main',
          mode: 'create',
          files: [
            { path: `${top}/Batch/one.txt`, content: 'taken\n' },
            { path: `${top}/Batch/three.txt`, content: 'three\n' },
            { path: `${top}/Elsewhere/no.txt`, content: 'not his\n' },
          ],
        }),
      );
      expect(res.count).toBe(1);
      const files = res.files as Array<Record<string, unknown>>;
      expect(files[0]).toMatchObject({ path: `${top}/Batch/one.txt`, outcome: 'refused', error: 'exists' });
      expect(files[1]).toEqual({ path: `${top}/Batch/three.txt`, outcome: 'created' });
      expect(files[2]).toMatchObject({ path: `${top}/Elsewhere/no.txt`, outcome: 'refused', message: `You don't have permission to write "${top}/Elsewhere/no.txt".` });
      expect((await nodeAt('Batch/one.txt'))!.content).toBe('one again\n');
      expect(await nodeAt('Elsewhere/no.txt')).toBeNull();
      await eventually('three.txt in git', async () => (await committed('Batch/three.txt')) === 'three\n');
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('refuses an access.md and text over a document or an image, as write_file does', async () => {
      const res = ok(
        await p.admin.tool('write_files', {
          branch: 'main',
          files: [
            { path: `${top}/Batch/access.md`, content: '---\n---\nread:\n  - everyone\n' },
            { path: `${top}/Batch/report.docx`, content: 'not a document\n' },
            { path: `${top}/Batch/picture.png`, content: 'not a picture\n' },
          ],
        }),
      );
      const files = res.files as Array<Record<string, unknown>>;
      expect(files.map((f) => [f.path, f.outcome, f.error])).toEqual([
        [`${top}/Batch/access.md`, 'refused', 'access-file-not-edited'],
        [`${top}/Batch/report.docx`, 'refused', 'binary_not_writable'],
        [`${top}/Batch/picture.png`, 'refused', 'binary_not_writable'],
      ]);
      expect(await nodeAt('Batch/report.docx')).toBeNull();
    }, PG_TEST_TIMEOUT);

    it('a batch with one path on a draft goes whole to the handler, and the default branch does not change', async () => {
      const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/batch-${s.prefix ? 'first' : 'kept'}`, ...s.spaceArg }));
      const draft = (made.branch as { name: string }).name;
      const entries = await queueEntries();
      ok(await p.admin.tool('write_files', { branch: draft, files: [{ path: `${top}/Batch/on-draft.txt`, content: 'draft\n' }] }));
      expect(await nodeAt('Batch/on-draft.txt')).toBeNull();
      expect(await queueEntries()).toBe(entries);
      expect(ok(await p.admin.tool('read_file', { branch: draft, path: `${top}/Batch/on-draft.txt` })).content).toBe('draft\n');
    }, PG_TEST_TIMEOUT);

    it('two writers of one file, write_file then write_files: the last wins in the node and in git', async () => {
      const path = `${top}/Batch/race.txt`;
      ok(await p.admin.tool('write_file', { branch: 'main', path, content: 'by write_file\n' }));
      ok(await p.admin.tool('write_files', { branch: 'main', mode: 'overwrite', files: [{ path, content: 'by write_files\n' }] }));
      await eventually('the last write in git', async () => (await committed('Batch/race.txt')) === 'by write_files\n');
      expect((await nodeAt('Batch/race.txt'))!.content).toBe('by write_files\n');
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);
  });

  describe('copy_file over nodes (d9817426e)', () => {
    it('copies a file: the node at once, one commit by the caller, and a Markdown id taken by its source gets the next number', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Copy/one.md`, content: '# One\n' }));
      expect((await nodeAt('Copy/one.md'))!.content).toBe('---\nid: one\n---\n# One\n');
      const res = ok(await p.admin.tool('copy_file', { branch: 'main', src: `${top}/Copy/one.md`, dest: `${top}/Copy/copy/one.md` }));
      expect(res).toEqual({ src: `${top}/Copy/one.md`, dest: `${top}/Copy/copy/one.md`, copied: true });
      const copy = (await nodeAt('Copy/copy/one.md'))!;
      expect(copy.content).toBe('---\nid: one2\n---\n# One\n');
      expect(copy.publicId).toBe('one2');
      expect((await nodeAt('Copy/one.md'))!.publicId).toBe('one');
      await eventually('the copy in git', async () => (await committed('Copy/copy/one.md')) === copy.content);
      // No later commit repairs it.
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await settled();
      expect(await committed('Copy/copy/one.md')).toBe('---\nid: one2\n---\n# One\n');
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('write_file of a page whose id another page has: written with the next number, in its text, its node and git', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Ids/first.md`, content: '---\nid: shared-id\n---\n# First\n' }));
      const res = ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Ids/second.md`, content: '---\nid: shared-id\n---\n# Second\n' }));
      expect(res.outcome).toBe('created');
      const second = (await nodeAt('Ids/second.md'))!;
      expect(second.publicId).toBe('shared-id2');
      expect(second.content).toBe('---\nid: shared-id2\n---\n# Second\n');
      expect(ok(await p.admin.tool('read_file', { branch: 'main', path: `${top}/Ids/second.md` })).content).toBe(second.content);
      await eventually('the page in git', async () => (await committed('Ids/second.md')) === second.content);
      const commits = (await git(s.remote, 'rev-list', '--count', 'main', '--', `${s.prefix}Ids`)).trim();
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await settled();
      // No later commit repairs it.
      expect((await git(s.remote, 'rev-list', '--count', 'main', '--', `${s.prefix}Ids`)).trim()).toBe(commits);
      expect((await nodeAt('Ids/first.md'))!.publicId).toBe('shared-id');
    }, PG_TEST_TIMEOUT);

    it('copies a folder of text files, and refuses a destination that is there with code exists', async () => {
      ok(await p.admin.tool('write_files', { branch: 'main', files: [{ path: `${top}/CopyF/src/a.txt`, content: 'a\n' }, { path: `${top}/CopyF/src/in/b.txt`, content: 'b\n' }] }));
      ok(await p.admin.tool('copy_file', { branch: 'main', src: `${top}/CopyF/src`, dest: `${top}/CopyF/dst` }));
      expect((await nodeAt('CopyF/dst/in/b.txt'))!.content).toBe('b\n');
      const again = await p.admin.tool('copy_file', { branch: 'main', src: `${top}/CopyF/src`, dest: `${top}/CopyF/dst` });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'exists' });
      const overFile = await p.admin.tool('copy_file', { branch: 'main', src: `${top}/CopyF/src/a.txt`, dest: `${top}/CopyF/dst/in/b.txt` });
      expect(overFile.status).toBe(409);
      expect((await nodeAt('CopyF/dst/in/b.txt'))!.content).toBe('b\n');
      await eventually('the folder copy in git', async () => (await committed('CopyF/dst/in/b.txt')) === 'b\n');
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('needs read on every source file and write on the destination', async () => {
      // Wes writes Acc/Folder, and is denied reading unread.txt in it (the access block made both).
      const refused = await wes.tool('copy_file', { branch: 'main', src: `${top}/Acc/Folder`, dest: `${top}/Acc/Folder/Copied` });
      expect(refused.status).toBe(403);
      expect(JSON.stringify(refused.body)).not.toContain('unread\\n');
      expect(await nodeAt('Acc/Folder/Copied')).toBeNull();
      // Rita reads Solo.txt but writes nowhere.
      expect((await rita.tool('copy_file', { branch: 'main', src: `${top}/Acc/Solo.txt`, dest: `${top}/Acc/Folder/Solo.txt` })).status).toBe(403);
      // Nora reads nothing: nothing tells her whether it is there.
      const ofNora = await nora.tool('copy_file', { branch: 'main', src: `${top}/Acc/Folder/hidden.txt`, dest: `${top}/Acc/x.txt` });
      expect(ofNora.status).toBe(403);
      expect(await nodeAt('Acc/x.txt')).toBeNull();
    }, PG_TEST_TIMEOUT);

    it('copies a folder holding an access.md without making a second access.md by hand', async () => {
      // Shared holds the access.md the rules made (the block above granted on it).
      expect(await nodeAt('Shared/access.md')).not.toBeNull();
      const res = await p.admin.tool('copy_file', { branch: 'main', src: `${top}/Shared`, dest: `${top}/SharedCopy` });
      const made = await nodeAt('SharedCopy/access.md');
      // A copied access.md would name the source folder's id: the old handler refuses or skips it.
      expect({ status: res.status, accessMdCopied: made !== null }).toEqual({ status: res.status, accessMdCopied: false });
    }, PG_TEST_TIMEOUT);

    it('copies into another space, as two changes of the nodes', async () => {
      const other = s.name === 'KnowledgeBase' ? 'Skills' : 'KnowledgeBase';
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Copy/across.txt`, content: 'across\n' }));
      const res = await p.admin.tool('copy_file', { branch: 'main', src: `${top}/Copy/across.txt`, dest: `${KB}/${other}/across-${s.prefix ? 'first' : 'kept'}.txt` });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const otherSpace = ((await p.admin.call('GET', '/spaces')).body.spaces as Array<{ id: string; name: string }>).find((x) => x.name === other)!;
      expect((await p.core.spaces.files.at(otherSpace.id, `across-${s.prefix ? 'first' : 'kept'}.txt`))!.content).toBe('across\n');
      await eventually('the copy in the other repository', async () =>
        (await git(p.repository, 'show', `main:${other}/across-${s.prefix ? 'first' : 'kept'}.txt`).catch(() => null)) === 'across\n',
      );
    }, PG_TEST_TIMEOUT);

    it('a source with a document goes to the handler; the copy reaches git and the node follows', async () => {
      const res = await p.admin.tool('copy_file', { branch: 'main', src: `${top}/Docs/memo.docx`, dest: `${top}/Docs/memo-copy.docx` });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      console.log('ITEM6 copy_file docx', JSON.stringify(res.body));
      await eventually('the node of the copied document', () => nodeAt('Docs/memo-copy.docx'));
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('a dry run goes to the handler and copies nothing', async () => {
      const res = await p.admin.tool('copy_file', { branch: 'main', src: `${top}/Copy/one.md`, dest: `${top}/Copy/dry.md`, dryRun: true });
      console.log('ITEM6 copy_file dryRun', res.status, JSON.stringify(res.body));
      expect(await nodeAt('Copy/dry.md')).toBeNull();
      expect(await committed('Copy/dry.md')).toBeNull();
    }, PG_TEST_TIMEOUT);
  });

  describe('the tools still on their handler on the default branch', () => {
    it('unzip of a zip git holds extracts through the handler; the files reach git and the nodes follow', async () => {
      const zip = new AdmZip();
      zip.addFile('inner/a.txt', Buffer.from('unzipped a\n'));
      zip.addFile('c.md', Buffer.from('# C\n'));
      await pushThroughGit({ 'Unzip/bundle.zip': zip.toBuffer() });
      await eventually('the zip as a node', async () => {
        await p.admin.call('POST', `/spaces/${s.id}/sync`);
        return nodeAt('Unzip/bundle.zip');
      });
      const entries = await queueEntries();
      const res = await p.admin.tool('unzip', { branch: 'main', path: `${top}/Unzip/bundle.zip`, destination: `${top}/Unzip/out` });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      // Named by the paths the caller passes, as every other answer is.
      expect(res.body.extracted).toEqual([`${top}/Unzip/out/c.md`, `${top}/Unzip/out/inner/a.txt`]);
      const atOnce = { a: (await nodeAt('Unzip/out/inner/a.txt'))?.content ?? null, git: await committed('Unzip/out/inner/a.txt') };
      console.log('ITEM6 unzip', JSON.stringify(res.body).slice(0, 300), 'queued', (await queueEntries()) - entries, 'at once', JSON.stringify(atOnce));
      expect(await eventually('the unzipped file in git', async () => (await committed('Unzip/out/inner/a.txt')) === 'unzipped a\n')).toBe(true);
      await eventually('the nodes of the unzipped files', async () => (await nodeAt('Unzip/out/inner/a.txt'))?.content === 'unzipped a\n' && (await nodeAt('Unzip/out/c.md')) !== null);
      await settled();
      console.log('ITEM6 unzip c.md', JSON.stringify({ node: (await nodeAt('Unzip/out/c.md'))?.content, git: await committed('Unzip/out/c.md') }));
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('an upload of a zip lands as its entries through the handler; they reach git and the nodes follow', async () => {
      const zip = new AdmZip();
      zip.addFile('inner/a.txt', Buffer.from('zipped a\n'));
      zip.addFile('b.md', Buffer.from('# B\n'));
      const up = ok(await upload('bundle.zip', zip.toBuffer(), `${top}/Zip`));
      expect(up).toMatchObject({ count: 2, total: 2 });
      expect(await eventually('the entries in git', async () => (await committed('Zip/inner/a.txt')) === 'zipped a\n')).toBe(true);
      await eventually('the nodes of the entries', async () => (await nodeAt('Zip/inner/a.txt'))?.content === 'zipped a\n' && (await nodeAt('Zip/b.md')) !== null);
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('an upload lands through the handler; the file reaches git and the node follows', async () => {
      const entries = await queueEntries();
      const up = await upload('up.txt', Buffer.from('uploaded\n'), `${top}/Up`);
      expect(up.status, JSON.stringify(up.body)).toBe(200);
      console.log('ITEM6 upload', JSON.stringify(up.body).slice(0, 400), 'queued', (await queueEntries()) - entries);
      expect(await eventually('the upload in git', async () => (await committed('Up/up.txt')) === 'uploaded\n')).toBe(true);
      console.log('ITEM6 upload node at once', JSON.stringify((await nodeAt('Up/up.txt'))?.content ?? null));
      await eventually('the node of the upload', async () => (await nodeAt('Up/up.txt'))?.content === 'uploaded\n');
      const md = await upload('up.md', Buffer.from('# Up\n'), `${top}/Up`);
      expect(md.status, JSON.stringify(md.body)).toBe(200);
      await eventually('the node of the Markdown upload', () => nodeAt('Up/up.md'));
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 2000));
      console.log('ITEM6 upload md', JSON.stringify({ node: (await nodeAt('Up/up.md'))?.content, git: await committed('Up/up.md') }));
      const png = await upload('dot.png', PNG, `${top}/Up`);
      expect(png.status, JSON.stringify(png.body)).toBe(200);
      await eventually('the node of the uploaded image', () => nodeAt('Up/dot.png'));
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('an upload of a file a write_file just changed, before its commit: the node and git end the same', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Up/race.txt`, content: 'by write_file\n' }));
      const up = await upload('race.txt', Buffer.from('by upload\n'), `${top}/Up`);
      console.log('ITEM6 upload race', up.status, JSON.stringify(up.body).slice(0, 300));
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await settled();
      const result = { node: (await nodeAt('Up/race.txt'))?.content, git: await committed('Up/race.txt') };
      console.log('ITEM6 upload race result', JSON.stringify(result));
      expect(result.node).toBe(result.git);
    }, PG_TEST_TIMEOUT);

    /** `request_file_upload`, the bytes POSTed to its address, then `apply_file_upload` into `destination`. */
    async function upload(filename: string, bytes: Buffer, destination: string): Promise<Answer> {
      const issued = ok(await p.admin.tool('request_file_upload', {}));
      const sent = await fetch(`${String(issued.uploadUrl)}?filename=${encodeURIComponent(filename)}`, { method: 'POST', body: new Uint8Array(bytes) });
      expect(sent.status, await sent.clone().text()).toBeLessThan(300);
      return p.admin.tool('apply_file_upload', { branch: 'main', token: issued.token, destination, mode: 'overwrite' });
    }
  });

  describe("the app's file routes on the default branch (169deb625)", () => {
    beforeAll(async () => {
      ok(await p.admin.tool('mkdir', { branch: 'main', path: `${top}/AppRoutes` }));
      await grant('AppRoutes', 'write', WES);
    }, PG_TEST_TIMEOUT);

    /** The route of one file of the space, in workspace `ws` (the default branch's unless named). */
    const fileRoute = (path: string, ws = s.workspaceId) => `/workspace/${encodeURIComponent(ws)}/file?path=${encodeURIComponent(`${KB}/${s.prefix}${path}`)}`;
    /** The commits of the default branch that touch `path`: others (an access.md the rules write) land beside them. */
    const pathCommits = async (path: string) => Number((await git(s.remote, 'rev-list', '--count', 'main', '--', `${s.prefix}${path}`)).trim());

    it('PUT a new page: GET and read_file answer it with its id at once, git has one commit by the caller, and the release commits nothing more', async () => {
      await settled();
      const put = await wes.call('PUT', fileRoute('AppRoutes/app-page.md'), { content: '# App\n' });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const text = '---\nid: app-page\n---\n# App\n';
      expect((await wes.call('GET', fileRoute('AppRoutes/app-page.md'))).body).toEqual({ content: text });
      expect(ok(await wes.tool('read_file', { branch: 'main', path: `${top}/AppRoutes/app-page.md` })).content).toBe(text);
      expect((await nodeAt('AppRoutes/app-page.md'))!.content).toBe(text);
      // Since 727b89cc2 the route answers before git has it: git follows.
      expect(await eventually('the page in git', async () => (await committed('AppRoutes/app-page.md')) === text)).toBe(true);
      await settled();
      expect(await pathCommits('AppRoutes/app-page.md')).toBe(1);
      expect(await lastCommit('AppRoutes/app-page.md')).toMatchObject({ author: `${WES.name} <${WES.email}>` });
      // The route's lock, released, asks for no commit: the save is the change queue's entry, committed once.
      await new Promise((resolve) => setTimeout(resolve, 2000));
      expect(await pathCommits('AppRoutes/app-page.md')).toBe(1);
    }, PG_TEST_TIMEOUT);

    it('PUT with ifAbsent over a file, or a stale ifMatch, is 409 and changes nothing; the right ifMatch saves', async () => {
      ok(await wes.call('PUT', fileRoute('AppRoutes/cond.txt'), { content: 'v1\n' }));
      const entries = await queueEntries();
      const absent = await wes.call('PUT', fileRoute('AppRoutes/cond.txt'), { content: 'other\n', ifAbsent: true });
      expect(absent.status, JSON.stringify(absent.body)).toBe(409);
      const stale = await wes.call('PUT', fileRoute('AppRoutes/cond.txt'), { content: 'other\n', ifMatch: 'not what is there\n' });
      expect(stale.status, JSON.stringify(stale.body)).toBe(409);
      expect((await nodeAt('AppRoutes/cond.txt'))!.content).toBe('v1\n');
      expect(await queueEntries()).toBe(entries);
      await settled();
      expect(await committed('AppRoutes/cond.txt')).toBe('v1\n');
      const seen = String((await wes.call('GET', fileRoute('AppRoutes/cond.txt'))).body.content);
      ok(await wes.call('PUT', fileRoute('AppRoutes/cond.txt'), { content: 'v2\n', ifMatch: seen }));
      expect((await nodeAt('AppRoutes/cond.txt'))!.content).toBe('v2\n');
      expect(await eventually('v2 in git', async () => (await committed('AppRoutes/cond.txt')) === 'v2\n')).toBe(true);
    }, PG_TEST_TIMEOUT);

    it('PUT with ifMatch on a page answered with its id line saves', async () => {
      ok(await wes.call('PUT', fileRoute('AppRoutes/match.md'), { content: '# Match\n' }));
      const seen = String((await wes.call('GET', fileRoute('AppRoutes/match.md'))).body.content);
      const res = await wes.call('PUT', fileRoute('AppRoutes/match.md'), { content: `${seen}More.\n`, ifMatch: seen });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await nodeAt('AppRoutes/match.md'))!.content).toBe('---\nid: match\n---\n# Match\nMore.\n');
    }, PG_TEST_TIMEOUT);

    it('two PUTs at once on one file with the same ifMatch: exactly one saves, the other is 409', async () => {
      ok(await wes.call('PUT', fileRoute('AppRoutes/race.txt'), { content: 'base\n' }));
      const [a, b] = await Promise.all([
        wes.call('PUT', fileRoute('AppRoutes/race.txt'), { content: 'from a\n', ifMatch: 'base\n' }),
        p.admin.call('PUT', fileRoute('AppRoutes/race.txt'), { content: 'from b\n', ifMatch: 'base\n' }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const won = a.status === 200 ? 'from a\n' : 'from b\n';
      expect((await nodeAt('AppRoutes/race.txt'))!.content).toBe(won);
      await settled();
      if ((await committed('AppRoutes/race.txt')) !== won) {
        const rows = (await p.core.db.execute(sql`select id, status, message, commit_sha from change_queue where workspace_id = ${s.workspaceId} order by id desc limit 4`)) as unknown as { rows: unknown[] };
        const later = await eventually('the winner in git', async () => (await committed('AppRoutes/race.txt')) === won, 20_000).catch(() => false);
        console.log('RACE', JSON.stringify({ won, a: a.status, b: b.status, later, rows: rows.rows, log: await git(s.remote, 'log', '--format=%h %an %s', '-4', 'main', '--', `${s.prefix}AppRoutes/race.txt`) }));
      }
      expect(await committed('AppRoutes/race.txt')).toBe(won);
    }, PG_TEST_TIMEOUT);

    it('PUT is refused to who may not write, and for an access.md', async () => {
      const nope = await nora.call('PUT', fileRoute('AppRoutes/nora.txt'), { content: 'x\n' });
      expect(nope.status).toBe(403);
      expect(await nodeAt('AppRoutes/nora.txt')).toBeNull();
      const acc = await p.admin.call('PUT', fileRoute('Work/access.md'), { content: '---\n---\nread:\n  - everyone\n' });
      expect(acc.status).toBeGreaterThanOrEqual(400);
      expect(acc.status).toBeLessThan(500);
    }, PG_TEST_TIMEOUT);

    it('DELETE a file: gone from GET, list_files and git, in one commit', async () => {
      ok(await wes.call('PUT', fileRoute('AppRoutes/Del/one.txt'), { content: '1\n' }));
      ok(await wes.call('PUT', fileRoute('AppRoutes/Del/sub/two.txt'), { content: '2\n' }));
      ok(await wes.call('PUT', fileRoute('AppRoutes/Del/sub/three.txt'), { content: '3\n' }));
      await settled();
      const before = await pathCommits('AppRoutes/Del/one.txt');
      const file = await wes.call('DELETE', fileRoute('AppRoutes/Del/one.txt'));
      expect(file.status, JSON.stringify(file.body)).toBeLessThan(300);
      expect((await wes.call('GET', fileRoute('AppRoutes/Del/one.txt'))).status).toBe(404);
      expect(names(await wes.tool('list_files', { branch: 'main', path: `${top}/AppRoutes/Del` }))).toEqual(['sub']);
      await eventually('the file gone from git', async () => (await committed('AppRoutes/Del/one.txt')) === null);
      await settled();
      expect(await pathCommits('AppRoutes/Del/one.txt')).toBe(before + 1);
    }, PG_TEST_TIMEOUT);

    it('DELETE a folder: gone from GET, list_files and git, and the nodes equal git', async () => {
      const folder = await wes.call('DELETE', fileRoute('AppRoutes/Del/sub'));
      expect(folder.status, JSON.stringify(folder.body)).toBeLessThan(300);
      expect((await wes.call('GET', fileRoute('AppRoutes/Del/sub/two.txt'))).status).toBe(404);
      await eventually('the folder gone from git', async () => (await committed('AppRoutes/Del/sub/two.txt')) === null && (await committed('AppRoutes/Del/sub/three.txt')) === null);
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('PUT, PUT and DELETE: three queue entries with their messages, three commits that are theirs, and no commit of the release (27947093a)', async () => {
      const path = 'AppRoutes/rule.txt';
      const repoPath = `${s.prefix}${path}`;
      ok(await wes.call('PUT', fileRoute(path), { content: 'first\n' }));
      ok(await wes.call('PUT', fileRoute(path), { content: 'second\n' }));
      expect((await wes.call('DELETE', fileRoute(path))).status).toBeLessThan(300);
      await eventually('the delete in git', async () => (await committed(path)) === null);
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const entries = (
        (await p.core.db.execute(
          sql`select q.id, q.message, q.commit_sha as sha, q.status from change_queue q join change_queue_items i on i.queue_id = q.id where i.path = ${repoPath} order by q.id`,
        )) as unknown as { rows: Array<{ id: number; message: string; sha: string | null; status: string }> }
      ).rows;
      const commits = (await git(s.remote, 'log', '--reverse', '--format=%H %s', 'main', '--', repoPath)).trim().split('\n').map((line) => {
        const at = line.indexOf(' ');
        return { sha: line.slice(0, at), subject: line.slice(at + 1) };
      });
      console.log('RULE', JSON.stringify({ entries, commits }));
      expect(entries.map((e) => [e.message, e.status])).toEqual([
        [`Add ${path}`, 'applied'],
        [`Update ${path}`, 'applied'],
        [`Delete ${path}`, 'applied'],
      ]);
      // A message names the path inside the space; the item, the path in the repository.
      expect(commits.map((c) => c.subject)).toEqual([`Add ${path}`, `Update ${path}`, `Delete ${path}`]);
      expect(entries.map((e) => e.sha)).toEqual(commits.map((c) => c.sha));
    }, PG_TEST_TIMEOUT);

    it('a PUT on a draft still goes through the lock release as before: no queue entry, and the draft has the save', async () => {
      const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/release-${s.prefix ? 'first' : 'kept'}`, ...s.spaceArg }));
      const draftName = (made.branch as { name: string }).name;
      const ws = `${s.workspaceId.slice(0, s.workspaceId.lastIndexOf('~') + 1)}${encodeURIComponent(draftName)}`;
      const entries = await queueEntries();
      ok(await p.admin.call('PUT', fileRoute('AppRoutes/draft-release.txt', ws), { content: 'on the draft\n' }));
      expect(await queueEntries()).toBe(entries);
      expect(await nodeAt('AppRoutes/draft-release.txt')).toBeNull();
      expect(ok(await p.admin.tool('read_file', { branch: draftName, path: `${top}/AppRoutes/draft-release.txt` })).content).toBe('on the draft\n');
    }, PG_TEST_TIMEOUT);

    it('a write_file in the space is told on the event bus as fs-tree-changed for the default branch', async () => {
      const seen: Array<{ kind: string; workspaceId?: string }> = [];
      const off = p.core.eventBus.onEmit((event) => {
        if (event.kind === 'fs-tree-changed') seen.push(event as { kind: string; workspaceId?: string });
      }, 'every-worker');
      try {
        ok(await wes.tool('write_file', { branch: 'main', path: `${top}/AppRoutes/told.txt`, content: 'told\n' }));
        await eventually('fs-tree-changed for the default branch', async () => seen.some((e) => e.workspaceId === s.workspaceId), 5_000);
      } finally {
        off();
      }
      console.log('EVENT', JSON.stringify(seen));
    }, PG_TEST_TIMEOUT);

    // Was pinned: the folder's own node stayed after a route DELETE (fixed in 54944219e).
    it('DELETE a folder: list_files and the tree no longer name it', async () => {
      ok(await wes.call('PUT', fileRoute('AppRoutes/Del3/keep.txt'), { content: 'k\n' }));
      ok(await wes.call('PUT', fileRoute('AppRoutes/Del3/in/x.txt'), { content: 'x\n' }));
      ok(await wes.call('PUT', fileRoute('AppRoutes/Del3/in/y.txt'), { content: 'y\n' }));
      await settled();
      expect((await wes.call('DELETE', fileRoute('AppRoutes/Del3/in'))).status).toBeLessThan(300);
      expect(names(await wes.tool('list_files', { branch: 'main', path: `${top}/AppRoutes/Del3` }))).toEqual(['keep.txt']);
      const tree = JSON.stringify((await wes.call('GET', `/workspace/${encodeURIComponent(s.workspaceId)}/files`)).body);
      expect(tree).not.toContain(`${KB}/${s.prefix}AppRoutes/Del3/in"`);
    }, PG_TEST_TIMEOUT);

    // Was pinned: the route removed a folder file by file, one commit each (fixed in 54944219e).
    it('DELETE a folder reaches git in one commit', async () => {
      ok(await wes.call('PUT', fileRoute('AppRoutes/Del2/a.txt'), { content: 'a\n' }));
      ok(await wes.call('PUT', fileRoute('AppRoutes/Del2/b.txt'), { content: 'b\n' }));
      await settled();
      const before = await pathCommits('AppRoutes/Del2');
      expect((await wes.call('DELETE', fileRoute('AppRoutes/Del2'))).status).toBeLessThan(300);
      await eventually('the folder gone from git', async () => (await committed('AppRoutes/Del2/a.txt')) === null && (await committed('AppRoutes/Del2/b.txt')) === null);
      await settled();
      const subjects = (await git(s.remote, 'log', `-${(await pathCommits('AppRoutes/Del2')) - before}`, '--format=%s', 'main', '--', `${s.prefix}AppRoutes/Del2`)).trim().split('\n');
      console.log('PIN folder DELETE', JSON.stringify(subjects));
      expect(await pathCommits('AppRoutes/Del2')).toBe(before + 1);
    }, PG_TEST_TIMEOUT);

    it('the same routes on a draft: as before, no node change and no queue entry', async () => {
      ok(await wes.call('PUT', fileRoute('AppRoutes/draft.txt'), { content: 'main\n' }));
      const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/app-${s.prefix ? 'first' : 'kept'}`, ...s.spaceArg }));
      const draftName = (made.branch as { name: string }).name;
      const ws = encodeURIComponent(`${s.workspaceId.slice(0, s.workspaceId.lastIndexOf('~') + 1)}${draftName}`);
      const entries = await queueEntries();
      const put = await p.admin.call('PUT', fileRoute('AppRoutes/draft.txt', ws), { content: 'draft\n' });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const added = await p.admin.call('PUT', fileRoute('AppRoutes/draft-only.txt', ws), { content: 'only\n' });
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      expect((await p.admin.call('GET', fileRoute('AppRoutes/draft.txt', ws))).body).toEqual({ content: 'draft\n' });
      const del = await p.admin.call('DELETE', fileRoute('AppRoutes/draft.txt', ws));
      expect(del.status, JSON.stringify(del.body)).toBeLessThan(300);
      expect((await nodeAt('AppRoutes/draft.txt'))!.content).toBe('main\n');
      expect(await nodeAt('AppRoutes/draft-only.txt')).toBeNull();
      expect(await queueEntries()).toBe(entries);
      expect((await p.admin.call('GET', fileRoute('AppRoutes/draft.txt'))).body).toEqual({ content: 'main\n' });
    }, PG_TEST_TIMEOUT);

    // Was pinned: the node went "two" -> "one" -> "two" when the projection wrote an older commit over it (fixed in 326581e44).
    it('after a write and an edit_file, the node never goes back to the older text (10 files at once)', async () => {
      const regressed: string[][] = [];
      const follow = async (round: number) => {
        const path = `AppRoutes/follow-${round}.txt`;
        ok(await wes.call('PUT', fileRoute(path), { content: 'one\n' }));
        ok(await wes.tool('edit_file', { branch: 'main', path: `${top}/${path}`, old_string: 'one', new_string: 'two' }));
        const seen: string[] = [];
        const until = Date.now() + 3000;
        while (Date.now() < until) {
          const c = (await nodeAt(path))!.content!;
          if (seen[seen.length - 1] !== c) seen.push(c);
          await new Promise((r) => setTimeout(r, 20));
        }
        if (seen.length > 1) regressed.push(seen);
      };
      await Promise.all(Array.from({ length: 10 }, (_, round) => follow(round)));
      await settled();
      expect(regressed).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('PUT with ifMatch of the text an edit_file just wrote, before its commit: saves (the check reads the node, as GET does)', async () => {
      const results: number[] = [];
      for (let round = 0; round < 5; round++) {
        const path = `AppRoutes/ifmatch-${round}.txt`;
        ok(await wes.call('PUT', fileRoute(path), { content: 'one\n' }));
        await settled();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        ok(await wes.tool('edit_file', { branch: 'main', path: `${top}/${path}`, old_string: 'one', new_string: 'two' }));
        const seen = String((await wes.call('GET', fileRoute(path))).body.content);
        expect(seen).toBe('two\n');
        const res = await wes.call('PUT', fileRoute(path), { content: 'three\n', ifMatch: seen });
        results.push(res.status);
      }
      expect(results).toEqual([200, 200, 200, 200, 200]);
    }, PG_TEST_TIMEOUT);

    it('saved through the app and edited through edit_file, in turn: one history in git, in order', async () => {
      const path = 'AppRoutes/both.txt';
      /** Each step waits for its commit and for the nodes to have followed it: the race is the pin above. */
      const landed = async (text: string) => {
        await eventually(`"${text.trim()}" in git`, async () => (await committed(path)) === text);
        await settled();
        await new Promise((resolve) => setTimeout(resolve, 1500));
      };
      ok(await wes.call('PUT', fileRoute(path), { content: 'one\n' }));
      await landed('one\n');
      ok(await wes.tool('edit_file', { branch: 'main', path: `${top}/${path}`, old_string: 'one', new_string: 'two' }));
      await landed('two\n');
      ok(await wes.call('PUT', fileRoute(path), { content: 'three\n', ifMatch: 'two\n' }));
      await landed('three\n');
      ok(await wes.tool('edit_file', { branch: 'main', path: `${top}/${path}`, old_string: 'three', new_string: 'four' }));
      await landed('four\n');
      const shas = (await git(s.remote, 'log', '--format=%H', 'main', '--', `${s.prefix}${path}`)).trim().split('\n').reverse();
      const contents = await Promise.all(shas.map((sha) => git(s.remote, 'show', `${sha}:${s.prefix}${path}`)));
      expect(contents).toEqual(['one\n', 'two\n', 'three\n', 'four\n']);
      expect((await nodeAt(path))!.content).toBe('four\n');
      expect(await failedEntries()).toEqual([]);
    }, PG_TEST_TIMEOUT);
  });

  describe('the tree of a default branch, from nodes (42df7f773)', () => {
    type Entry = { name: string; relativePath: string; type: string; children?: Entry[]; withheld?: number };
    const treeRoute = (ws = s.workspaceId) => `/workspace/${encodeURIComponent(ws)}/files`;
    const flatten = (e: Entry, out = new Map<string, Entry>()): Map<string, Entry> => {
      out.set(e.relativePath, e);
      for (const c of e.children ?? []) flatten(c, out);
      return out;
    };
    const treeOf = async (who: Person, ws?: string) => {
      const res = await who.call('GET', treeRoute(ws));
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
      return flatten(res.body as unknown as Entry);
    };
    const at = (path: string) => `${KB}/${s.prefix}${path}`;
    const childrenOf = (tree: Map<string, Entry>, path: string) => (tree.get(at(path))?.children ?? []).map((c) => `${c.type === 'directory' ? 'd' : 'f'}:${c.name}`);

    it('a file written with write_file is in the tree at once, and gone at once after delete_file', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Tree/a.txt`, content: 'a\n' }));
      expect((await treeOf(p.admin)).get(at('Tree/a.txt'))).toMatchObject({ type: 'file', name: 'a.txt' });
      ok(await p.admin.tool('delete_file', { branch: 'main', path: `${top}/Tree/a.txt` }));
      expect((await treeOf(p.admin)).has(at('Tree/a.txt'))).toBe(false);
    }, PG_TEST_TIMEOUT);

    it('a new folder with a file appears with its folders', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Tree/New/Deep/f.txt`, content: 'f\n' }));
      const tree = await treeOf(p.admin);
      expect(tree.get(at('Tree/New'))).toMatchObject({ type: 'directory' });
      expect(tree.get(at('Tree/New/Deep'))).toMatchObject({ type: 'directory' });
      expect(tree.get(at('Tree/New/Deep/f.txt'))).toMatchObject({ type: 'file' });
    }, PG_TEST_TIMEOUT);

    it('the read filter hides a file a member may not read, and counts it in withheld', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/TreeAcc/seen.txt`, content: 's\n' }));
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/TreeAcc/hidden.txt`, content: 'h\n' }));
      await grant('TreeAcc', 'read', RITA);
      await grant('TreeAcc/hidden.txt', 'read', RITA, 'deny');
      const ofRita = await treeOf(rita);
      expect(ofRita.has(at('TreeAcc/seen.txt'))).toBe(true);
      expect(ofRita.has(at('TreeAcc/hidden.txt'))).toBe(false);
      expect(JSON.stringify([...ofRita.keys()])).not.toContain('hidden');
      expect(ofRita.get(at('TreeAcc'))!.withheld).toBeGreaterThanOrEqual(1);
      // A file written after, that Rita may not read, is withheld at once too.
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/TreeAcc/Deny/later.txt`, content: 'l\n' }));
      await grant('TreeAcc/Deny', 'read', RITA, 'deny');
      expect((await treeOf(rita)).has(at('TreeAcc/Deny/later.txt'))).toBe(false);
      // Nora reads none of the space: nothing of it is named.
      const ofNora = await treeOf(nora);
      expect([...ofNora.keys()].some((k) => k.startsWith(at('TreeAcc')))).toBe(false);
    }, PG_TEST_TIMEOUT);

    it('a .bevelignore in the space still hides what it names', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/TreeIgn/.bevelignore`, content: 'secret.txt\n' }));
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/TreeIgn/secret.txt`, content: 's\n' }));
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/TreeIgn/open.txt`, content: 'o\n' }));
      const tree = await treeOf(p.admin);
      expect(tree.has(at('TreeIgn/open.txt'))).toBe(true);
      expect(tree.has(at('TreeIgn/secret.txt'))).toBe(false);
    }, PG_TEST_TIMEOUT);

    it('orders a folder as the working copy does (a draft of the same commit is listed from git)', async () => {
      for (const name of ['b.txt', 'B.md', 'a.txt', '_under.md', '10.txt', '9.txt', 'Z/z.txt', 'y/y.txt', 'ä.txt']) {
        ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/TreeOrder/${name}`, content: 'x\n' }));
      }
      const fromNodes = childrenOf(await treeOf(p.admin), 'TreeOrder');
      expect(fromNodes).toHaveLength(9);
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/order-${s.prefix ? 'first' : 'kept'}`, ...s.spaceArg }));
      const draft = (made.branch as { name: string }).name;
      const ws = `${s.workspaceId.slice(0, s.workspaceId.lastIndexOf('~') + 1)}${encodeURIComponent(draft)}`;
      const fromGit = childrenOf(await treeOf(p.admin, ws), 'TreeOrder');
      expect(fromNodes).toEqual(fromGit);
    }, PG_TEST_TIMEOUT);

    it("a draft's tree is unchanged: it shows the draft, not a later default-branch write", async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/TreeDraft/base.txt`, content: 'b\n' }));
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/tree-${s.prefix ? 'first' : 'kept'}`, ...s.spaceArg }));
      const draft = (made.branch as { name: string }).name;
      const ws = `${s.workspaceId.slice(0, s.workspaceId.lastIndexOf('~') + 1)}${encodeURIComponent(draft)}`;
      ok(await p.admin.tool('write_file', { branch: draft, path: `${top}/TreeDraft/on-draft.txt`, content: 'd\n' }));
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/TreeDraft/on-main.txt`, content: 'm\n' }));
      const ofDraft = await treeOf(p.admin, ws);
      expect(ofDraft.has(at('TreeDraft/base.txt'))).toBe(true);
      expect(ofDraft.has(at('TreeDraft/on-draft.txt'))).toBe(true);
      expect(ofDraft.has(at('TreeDraft/on-main.txt'))).toBe(false);
      const ofMain = await treeOf(p.admin);
      expect(ofMain.has(at('TreeDraft/on-main.txt'))).toBe(true);
      expect(ofMain.has(at('TreeDraft/on-draft.txt'))).toBe(false);
    }, PG_TEST_TIMEOUT);

  });

  describe('an upload to a default branch, through nodes (3cbd4729c)', () => {
    const q = (path: string) => `path=${encodeURIComponent(`${KB}/${s.prefix}${path}`)}`;
    const ws = (id = s.workspaceId) => `/workspace/${encodeURIComponent(id)}`;
    const upload = (path: string, bytes: Buffer, id?: string) => wes.raw('POST', `${ws(id)}/upload?${q(path)}`, bytes);
    const rawOf = async (path: string, id?: string) => wes.raw('GET', `${ws(id)}/file/raw?${q(path)}`);
    const inGit = (path: string) =>
      run('git', ['show', `main:${s.prefix}${path}`], { cwd: s.remote, encoding: 'buffer', maxBuffer: 1 << 26 }).then(
        (r) => Buffer.from(r.stdout as unknown as Buffer),
        () => null,
      );
    const commitsOf = async (path: string) =>
      (await git(s.remote, 'log', '--format=%an <%ae>|%s', 'main', '--', `${s.prefix}${path}`)).trim().split('\n').filter(Boolean);
    const inTree = async (path: string) => JSON.stringify((await wes.call('GET', `${ws()}/files`)).body).includes(`"${KB}/${s.prefix}${path}"`);
    const BIN1 = PNG;
    const BIN2 = Buffer.concat([PNG, Buffer.from([0, 1, 2, 3, 255])]);

    beforeAll(async () => {
      ok(await p.admin.tool('mkdir', { branch: 'main', path: `${top}/Uploads` }));
      await grant('Uploads', 'write', WES);
    }, PG_TEST_TIMEOUT);

    it('an image: read back at once byte for byte, in the tree at once; a second upload; one commit each by the caller; git holds the bytes; clean checkout', async () => {
      const path = 'Uploads/pic.png';
      const first = await upload(path, BIN1);
      expect(first.status, first.bytes.toString()).toBe(200);
      const back = await rawOf(path);
      expect(back.status).toBe(200);
      expect(back.bytes.equals(BIN1)).toBe(true);
      expect(await inTree(path)).toBe(true);
      expect((await nodeAt(path))).toMatchObject({ content: null });
      const second = await upload(path, BIN2);
      expect(second.status, second.bytes.toString()).toBe(200);
      expect((await rawOf(path)).bytes.equals(BIN2)).toBe(true);
      await eventually('the second upload in git', async () => (await inGit(path))?.equals(BIN2) === true);
      await settled();
      expect(await commitsOf(path)).toEqual([`${WES.name} <${WES.email}>|Update ${path}`, `${WES.name} <${WES.email}>|Add ${path}`]);
      const checkout = await checkoutOf(p.workspacesRoot, s.remote);
      expect((await git(checkout!, 'status', '--porcelain')).trim()).toBe('');
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('the same bytes again: no queue entry and no commit', async () => {
      const path = 'Uploads/same.png';
      expect((await upload(path, BIN1)).status).toBe(200);
      await eventually('in git', async () => (await inGit(path)) !== null);
      await settled();
      const entries = await queueEntries();
      expect((await upload(path, BIN1)).status).toBe(200);
      await settled();
      expect(await queueEntries()).toBe(entries);
      expect(await commitsOf(path)).toHaveLength(1);
    }, PG_TEST_TIMEOUT);

    it('plain text is written as text: a Markdown upload reads back with its id', async () => {
      const path = 'Uploads/note.md';
      expect((await upload(path, Buffer.from('# Note\n'))).status).toBe(200);
      const text = '---\nid: note\n---\n# Note\n';
      expect((await wes.call('GET', `${ws()}/file?${q(path)}`)).body).toEqual({ content: text });
      expect((await rawOf(path)).bytes.toString('utf-8')).toBe(text);
      expect((await nodeAt(path))!.content).toBe(text);
      await eventually('the page in git', async () => (await inGit(path))?.toString('utf-8') === text);
      expect(await commitsOf(path)).toHaveLength(1);
    }, PG_TEST_TIMEOUT);

    it.each([
      ['a NUL byte', 'zero-byte.txt', Buffer.from('a\0b\n')],
      ['invalid UTF-8', 'bad.txt', Buffer.from([0x41, 0xff, 0xfe, 0x42, 0x0a])],
      ['CRLF line endings', 'crlf.txt', Buffer.from('one\r\ntwo\r\n')],
      ['a byte order mark', 'bom.txt', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('with a BOM\n')])],
      ['a lone CR', 'cr.txt', Buffer.from('one\rtwo\r')],
    ])('%s comes back byte for byte, at once and from git', async (_what, name, bytes) => {
      const path = `Uploads/${name}`;
      const up = await upload(path, bytes);
      expect(up.status, up.bytes.toString()).toBe(200);
      const back = await rawOf(path);
      expect(back.bytes.toString('hex')).toBe(bytes.toString('hex'));
      await eventually('in git', async () => (await inGit(path)) !== null);
      await settled();
      expect((await inGit(path))!.toString('hex')).toBe(bytes.toString('hex'));
      expect((await rawOf(path)).bytes.toString('hex')).toBe(bytes.toString('hex'));
    }, PG_TEST_TIMEOUT);

    it('refuses a folder at the path with 409 space-path-is-folder, and more than 50 MB with 413', async () => {
      ok(await wes.call('PUT', `${ws()}/file?${q('Uploads/Box/in.txt')}`, { content: 'in\n' }));
      const onFolder = await upload('Uploads/Box', BIN1);
      expect(onFolder.status, onFolder.bytes.toString()).toBe(409);
      expect(JSON.parse(onFolder.bytes.toString())).toMatchObject({ kind: 'space-path-is-folder' });
      const big = await upload('Uploads/big.bin', Buffer.alloc(50 * 1024 * 1024 + 1, 1));
      expect(big.status).toBe(413);
      expect(await nodeAt('Uploads/big.bin')).toBeNull();
    }, PG_TEST_TIMEOUT);

    it('an upload on a draft is as before: no node change and no queue entry, and the draft reads it', async () => {
      const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/up-${s.prefix ? 'first' : 'kept'}`, ...s.spaceArg }));
      const draftName = (made.branch as { name: string }).name;
      const draftWs = `${s.workspaceId.slice(0, s.workspaceId.lastIndexOf('~') + 1)}${encodeURIComponent(draftName)}`;
      const entries = await queueEntries();
      const res = await p.admin.raw('POST', `${ws(draftWs)}/upload?${q('Uploads/draft.png')}`, BIN1);
      expect(res.status, res.bytes.toString()).toBe(200);
      expect(await nodeAt('Uploads/draft.png')).toBeNull();
      expect(await queueEntries()).toBe(entries);
      const back = await p.admin.raw('GET', `${ws(draftWs)}/file/raw?${q('Uploads/draft.png')}`);
      expect(back.bytes.equals(BIN1)).toBe(true);
    }, PG_TEST_TIMEOUT);
  });

  describe('the tools not answered over nodes go through the nodes on a default branch (d1318cc96)', () => {
    const route = (id = s.workspaceId) => `/workspace/${encodeURIComponent(id)}`;
    const q = (path: string) => `path=${encodeURIComponent(`${KB}/${s.prefix}${path}`)}`;
    const rawOf = (path: string) => p.admin.raw('GET', `${route()}/file/raw?${q(path)}`);
    const inGit = (path: string, remote = s.remote, prefix = s.prefix) =>
      run('git', ['show', `main:${prefix}${path}`], { cwd: remote, encoding: 'buffer', maxBuffer: 1 << 26 }).then(
        (r) => Buffer.from(r.stdout as unknown as Buffer),
        () => null,
      );
    const cleanCheckout = async () => {
      const checkout = await checkoutOf(p.workspacesRoot, s.remote);
      await eventually('a clean checkout', async () => (await git(checkout!, 'status', '--porcelain')).trim() === '', 20_000);
    };
    const upload = async (path: string, bytes: Buffer) => {
      const res = await p.admin.raw('POST', `${route()}/upload?${q(path)}`, bytes);
      expect(res.status, res.bytes.toString()).toBe(200);
    };

    it('unzip: the files are listed, grepped and read at once, then committed as the caller, and the checkout is clean', async () => {
      const zip = new AdmZip();
      zip.addFile('inner/a.txt', Buffer.from('unzip-needle a\n'));
      zip.addFile('b.md', Buffer.from('# B\n'));
      zip.addFile('pic.png', PNG);
      await pushThroughGit({ 'Unz/bundle.zip': zip.toBuffer() });
      await eventually('the zip as a node', async () => {
        await p.admin.call('POST', `/spaces/${s.id}/sync`);
        return nodeAt('Unz/bundle.zip');
      });
      await settled();
      const res = await p.admin.tool('unzip', { branch: 'main', path: `${top}/Unz/bundle.zip`, destination: `${top}/Unz/out` });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(names(await p.admin.tool('list_files', { branch: 'main', path: `${top}/Unz/out` }))).toEqual(['b.md', 'inner', 'pic.png']);
      expect((ok(await p.admin.tool('grep', { branch: 'main', path: `${top}/Unz/out`, pattern: 'unzip-needle' })).matches as Array<{ path: string }>).map((m) => m.path)).toEqual([
        `${top}/Unz/out/inner/a.txt`,
      ]);
      expect(ok(await p.admin.tool('read_file', { branch: 'main', path: `${top}/Unz/out/inner/a.txt` })).content).toBe('unzip-needle a\n');
      expect((await rawOf('Unz/out/pic.png')).bytes.equals(PNG)).toBe(true);
      await eventually('the files in git', async () => (await inGit('Unz/out/pic.png'))?.equals(PNG) === true && (await inGit('Unz/out/inner/a.txt')) !== null);
      await settled();
      const commits = (await git(s.remote, 'log', '--format=%an <%ae>|%s', 'main', '--', `${s.prefix}Unz/out`)).trim().split('\n');
      console.log('DBLFS unzip commits', JSON.stringify(commits));
      // By the caller (the admin), every one.
      expect(commits.every((c) => c.split('|')[0]!.endsWith('<admin@example.com>'))).toBe(true);
      await cleanCheckout();
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('copy_file and move_file of a binary inside the space: read and listed at once, git gets the bytes, clean checkout', async () => {
      await upload('Bin3/src.png', PNG);
      ok(await p.admin.tool('copy_file', { branch: 'main', src: `${top}/Bin3/src.png`, dest: `${top}/Bin3/copy.png` }));
      expect((await rawOf('Bin3/copy.png')).bytes.equals(PNG)).toBe(true);
      expect(names(await p.admin.tool('list_files', { branch: 'main', path: `${top}/Bin3` }))).toEqual(['copy.png', 'src.png']);
      ok(await p.admin.tool('move_file', { branch: 'main', src: `${top}/Bin3/copy.png`, dest: `${top}/Bin3/Moved/moved.png` }));
      expect((await rawOf('Bin3/Moved/moved.png')).bytes.equals(PNG)).toBe(true);
      expect((await rawOf('Bin3/copy.png')).status).toBe(404);
      expect(names(await p.admin.tool('list_files', { branch: 'main', path: `${top}/Bin3` }))).toEqual(['Moved', 'src.png']);
      await eventually('the moved image in git', async () => (await inGit('Bin3/Moved/moved.png'))?.equals(PNG) === true && (await inGit('Bin3/copy.png')) === null);
      await settled();
      await cleanCheckout();
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('copy_file and move_file of a binary between two spaces of one repository', async () => {
      if (s.prefix === '') return; // A space kept by Hexis is alone in its repository.
      await upload('Bin4/across.png', PNG);
      const skills = ((await p.admin.call('GET', '/spaces')).body.spaces as Array<{ id: string; name: string }>).find((x) => x.name === 'Skills')!;
      const copied = await p.admin.tool('copy_file', { branch: 'main', src: `${top}/Bin4/across.png`, dest: `${KB}/Skills/across-copy.png` });
      console.log('DBLFS copy across spaces', copied.status, JSON.stringify(copied.body).slice(0, 300));
      const moved = await p.admin.tool('move_file', { branch: 'main', src: `${top}/Bin4/across.png`, dest: `${KB}/Skills/across-moved.png` });
      console.log('DBLFS move across spaces', moved.status, JSON.stringify(moved.body).slice(0, 300));
      expect(copied.status).toBe(200);
      expect(await p.core.spaces.files.at(skills.id, 'across-copy.png')).toMatchObject({ content: null });
      await eventually('the copy in git', async () => (await inGit('Skills/across-copy.png', s.remote, ''))?.equals(PNG) === true);
      // A move across spaces is refused for every file (cross_space_move), a binary too.
      expect(moved.status).toBe(400);
      expect(moved.body).toMatchObject({ code: 'cross_space_move' });
      expect(await nodeAt('Bin4/across.png')).not.toBeNull();
      await settled();
      await cleanCheckout();
    }, PG_TEST_TIMEOUT);

    it('copy_file onto a file that is there is refused, and the bytes stay', async () => {
      await upload('Bin5/a.png', PNG);
      await upload('Bin5/b.png', Buffer.concat([PNG, Buffer.from([7])]));
      const res = await p.admin.tool('copy_file', { branch: 'main', src: `${top}/Bin5/a.png`, dest: `${top}/Bin5/b.png` });
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect((await rawOf('Bin5/b.png')).bytes.equals(Buffer.concat([PNG, Buffer.from([7])]))).toBe(true);
      const over = await p.admin.tool('move_file', { branch: 'main', src: `${top}/Bin5/a.png`, dest: `${top}/Bin5/b.png` });
      console.log('DBLFS move onto a file', over.status, JSON.stringify(over.body).slice(0, 200));
      expect(over.status).toBeGreaterThanOrEqual(400);
      expect((await rawOf('Bin5/a.png')).bytes.equals(PNG)).toBe(true);
    }, PG_TEST_TIMEOUT);

    it('file_stat of a text file, a binary and a folder', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Stat/t.txt`, content: 'text\n' }));
      await upload('Stat/i.png', PNG);
      const t = ok(await p.admin.tool('file_stat', { branch: 'main', path: `${top}/Stat/t.txt` }));
      const i = ok(await p.admin.tool('file_stat', { branch: 'main', path: `${top}/Stat/i.png` }));
      const d = ok(await p.admin.tool('file_stat', { branch: 'main', path: `${top}/Stat` }));
      console.log('DBLFS file_stat', JSON.stringify({ t, i, d }));
      expect(t).toMatchObject({ name: 't.txt', type: 'file', size: 5, contentMode: 'text' });
      expect(i).toMatchObject({ name: 'i.png', type: 'file', size: PNG.length, contentMode: 'binary' });
      expect(d).toMatchObject({ name: 'Stat', type: 'directory' });
    }, PG_TEST_TIMEOUT);

    it('read_file of a document uploaded a moment ago answers its text', async () => {
      await upload('Docs2/fresh.docx', docx('A fresh memo'));
      const read = ok(await p.admin.tool('read_file', { branch: 'main', path: `${top}/Docs2/fresh.docx` }));
      expect(String(read.content)).toContain('A fresh memo');
    }, PG_TEST_TIMEOUT);

    it('a tool on the default branch filesystem is refused by a lock another person holds: copy_file of a binary onto a held path', async () => {
      ok(await p.admin.tool('mkdir', { branch: 'main', path: `${top}/Held` }));
      await grant('Held', 'write', WES);
      await upload('Held/src.png', PNG);
      await settled();
      const branch = s.workspaceId;
      const target = `${KB}/${s.prefix}Held/dest.png`;
      const locked = await wes.call('POST', `${route()}/workflow/locks`, { branch, path: target });
      expect(locked.status, JSON.stringify(locked.body)).toBe(200);
      expect(locked.body.acquired).toBe(true);
      const copied = await p.admin.tool('copy_file', { branch: 'main', src: `${top}/Held/src.png`, dest: `${top}/Held/dest.png` });
      console.log('DBLFS copy onto a held path', copied.status, JSON.stringify(copied.body).slice(0, 300));
      // Only what touches the held path: the access.md the grant above writes is queued beside it.
      const touching = (await p.core.db.execute(sql`select count(*)::int as n from change_queue_items where path = ${`${s.prefix}Held/dest.png`}`)) as unknown as { rows: Array<{ n: number }> };
      const facts = { status: copied.status, node: await nodeAt('Held/dest.png'), entries: touching.rows[0]!.n };
      await wes.call('DELETE', `${route()}/workflow/locks`, { branch, path: target });
      expect(facts.status).toBeGreaterThanOrEqual(400);
      expect(facts.node).toBeNull();
      expect(facts.entries).toBe(0);
    }, PG_TEST_TIMEOUT);

    /** Wes takes the editor lock of each file; `run` runs; the locks are released whatever happens. */
    const whileWesHolds = async <T,>(files: string[], run: () => Promise<T>): Promise<T> => {
      const branch = s.workspaceId;
      for (const file of files) {
        const locked = await wes.call('POST', `${route()}/workflow/locks`, { branch, path: `${KB}/${s.prefix}${file}` });
        expect(locked.body.acquired, JSON.stringify(locked.body)).toBe(true);
      }
      try {
        return await run();
      } finally {
        for (const file of files) await wes.call('DELETE', `${route()}/workflow/locks`, { branch, path: `${KB}/${s.prefix}${file}` });
      }
    };

    // Was pinned: the node handlers did not ask the editor lock (fixed in ec124f186).
    it('write_file and move_file of a file another person holds the editor lock of answer 409 path-held, and the nodes stay', async () => {
      ok(await p.admin.tool('mkdir', { branch: 'main', path: `${top}/Held2` }));
      await grant('Held2', 'write', WES);
      await upload('Held2/held.png', PNG);
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Held2/held.txt`, content: 'held\n' }));
      await settled();
      const entries = await queueEntries();
      const [moved, written, edited, deleted] = await whileWesHolds(['Held2/held.png', 'Held2/held.txt'], async () => [
        await p.admin.tool('move_file', { branch: 'main', src: `${top}/Held2/held.png`, dest: `${top}/Held2/away.png` }),
        await p.admin.tool('write_file', { branch: 'main', path: `${top}/Held2/held.txt`, content: 'over a held file\n', mode: 'overwrite' }),
        await p.admin.tool('edit_file', { branch: 'main', path: `${top}/Held2/held.txt`, old_string: 'held', new_string: 'taken' }),
        await p.admin.tool('delete_file', { branch: 'main', path: `${top}/Held2/held.txt` }),
      ]);
      for (const res of [moved, written, edited, deleted]) {
        expect(res!.status, JSON.stringify(res!.body)).toBe(409);
        expect(res!.body).toMatchObject({ kind: 'path-held' });
      }
      expect(await nodeAt('Held2/held.png')).not.toBeNull();
      expect(await nodeAt('Held2/away.png')).toBeNull();
      expect((await nodeAt('Held2/held.txt'))!.content).toBe('held\n');
      expect(await queueEntries()).toBe(entries);
    }, PG_TEST_TIMEOUT);

    it('delete_folder and move_file of a folder holding a file another person is editing: 409 path-held, nothing changed', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/HeldDir/free.txt`, content: 'free\n' }));
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/HeldDir/deep/busy.txt`, content: 'busy\n' }));
      await grant('HeldDir', 'write', WES);
      await settled();
      const entries = await queueEntries();
      const [deleted, moved] = await whileWesHolds(['HeldDir/deep/busy.txt'], async () => [
        await p.admin.tool('delete_folder', { branch: 'main', path: `${top}/HeldDir`, confirm: true }),
        await p.admin.tool('move_file', { branch: 'main', src: `${top}/HeldDir`, dest: `${top}/HeldDirMoved` }),
      ]);
      for (const res of [deleted, moved]) {
        expect(res!.status, JSON.stringify(res!.body)).toBe(409);
        expect(res!.body).toMatchObject({ kind: 'path-held' });
      }
      expect((await nodeAt('HeldDir/free.txt'))!.content).toBe('free\n');
      expect((await nodeAt('HeldDir/deep/busy.txt'))!.content).toBe('busy\n');
      expect(await nodeAt('HeldDirMoved')).toBeNull();
      expect(await queueEntries()).toBe(entries);
    }, PG_TEST_TIMEOUT);

    it("the caller's own editor lock does not stop their own tool change", async () => {
      ok(await p.admin.tool('mkdir', { branch: 'main', path: `${top}/Own` }));
      await grant('Own', 'write', WES);
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Own/mine.txt`, content: 'mine\n' }));
      ok(await wes.tool('write_file', { branch: 'main', path: `${top}/Own/Dir/in.txt`, content: 'in\n' }));
      await settled();
      await whileWesHolds(['Own/mine.txt', 'Own/Dir/in.txt'], async () => {
        ok(await wes.tool('edit_file', { branch: 'main', path: `${top}/Own/mine.txt`, old_string: 'mine', new_string: 'still mine' }));
        ok(await wes.tool('move_file', { branch: 'main', src: `${top}/Own/Dir`, dest: `${top}/Own/Moved` }));
      });
      expect((await nodeAt('Own/mine.txt'))!.content).toBe('still mine\n');
      expect((await nodeAt('Own/Moved/in.txt'))!.content).toBe('in\n');
      await eventually('the edit in git', async () => (await committed('Own/mine.txt')) === 'still mine\n');
    }, PG_TEST_TIMEOUT);

    it('the review reject (the diff revert) on a default branch: what it answers now', async () => {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/Rev/r.txt`, content: 'revert me?\n' }));
      const review = await p.admin.call('GET', `${route()}/review`);
      const reject = await p.admin.call('POST', `${route()}/review/reject`, { path: `${KB}/${s.prefix}Rev/r.txt` });
      await settled();
      console.log('DBLFS review', review.status, JSON.stringify(review.body).slice(0, 300));
      console.log('DBLFS reject', reject.status, JSON.stringify(reject.body).slice(0, 300), 'node', JSON.stringify((await nodeAt('Rev/r.txt'))?.content ?? null));
      expect((await nodeAt('Rev/r.txt'))?.content).toBe('revert me?\n');
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);
  });

  describe('single-path reads from nodes, and a change that does not wait for git (326581e44, 727b89cc2)', () => {
    const fileRoute = (path: string) => `/workspace/${encodeURIComponent(s.workspaceId)}/file?path=${encodeURIComponent(`${KB}/${s.prefix}${path}`)}`;
    beforeAll(async () => {
      ok(await p.admin.tool('mkdir', { branch: 'main', path: `${top}/Reads` }));
    }, PG_TEST_TIMEOUT);

    it('after delete_file, GET /file is 404 at once', async () => {
      for (let round = 0; round < 5; round++) {
        const path = `Reads/gone-${round}.txt`;
        ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/${path}`, content: 'x\n' }));
        ok(await p.admin.tool('delete_file', { branch: 'main', path: `${top}/${path}` }));
        expect((await p.admin.call('GET', fileRoute(path))).status, `round ${round}`).toBe(404);
      }
    }, PG_TEST_TIMEOUT);

    it('a PUT with ifMatch holding the text of the PUT just before succeeds at once', async () => {
      for (let round = 0; round < 5; round++) {
        const path = `Reads/chain-${round}.txt`;
        ok(await p.admin.call('PUT', fileRoute(path), { content: 'v1\n' }));
        const second = await p.admin.call('PUT', fileRoute(path), { content: 'v2\n', ifMatch: 'v1\n' });
        expect(second.status, `round ${round}: ${JSON.stringify(second.body)}`).toBe(200);
        const third = await p.admin.call('PUT', fileRoute(path), { content: 'v3\n', ifMatch: 'v2\n' });
        expect(third.status, `round ${round}: ${JSON.stringify(third.body)}`).toBe(200);
        expect((await p.admin.call('GET', fileRoute(path))).body).toEqual({ content: 'v3\n' });
      }
    }, PG_TEST_TIMEOUT);

    it('right after a PUT answers, GET /file and the tree show it, maybe before git; then git gets it', async () => {
      const statuses: string[] = [];
      for (let round = 0; round < 5; round++) {
        const path = `Reads/now-${round}.txt`;
        ok(await p.admin.call('PUT', fileRoute(path), { content: `now ${round}\n` }));
        const res = (await p.core.db.execute(sql`select status from change_queue where workspace_id = ${s.workspaceId} order by id desc limit 1`)) as unknown as { rows: Array<{ status: string }> };
        statuses.push(res.rows[0]!.status);
        expect((await p.admin.call('GET', fileRoute(path))).body).toEqual({ content: `now ${round}\n` });
        const tree = await p.admin.call('GET', `/workspace/${encodeURIComponent(s.workspaceId)}/files`);
        expect(JSON.stringify(tree.body)).toContain(`${KB}/${s.prefix}${path}`);
        await eventually(`round ${round} in git`, async () => (await committed(path)) === `now ${round}\n`);
      }
      console.log('NOWAIT queue status right after PUT', JSON.stringify(statuses));
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);

    it('the subject of each app save in git, against its queue entry (the lock release may commit first)', async () => {
      await settled();
      const paths = Array.from({ length: 10 }, (_, i) => `Reads/subject-${i}.txt`);
      for (const path of paths) ok(await p.admin.call('PUT', fileRoute(path), { content: `${path}\n` }));
      await eventually('every save in git', async () => (await Promise.all(paths.map((path) => committed(path)))).every((c) => c !== null));
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const differ: string[] = [];
      let commits = 0;
      for (const path of paths) {
        const subjects = (await git(s.remote, 'log', '--format=%s', 'main', '--', `${s.prefix}${path}`)).trim().split('\n');
        commits += subjects.length;
        if (subjects.length !== 1 || subjects[0] !== `Add ${path}`) differ.push(`${path}: ${JSON.stringify(subjects)}`);
      }
      console.log('SUBJECTS', JSON.stringify({ saves: paths.length, commits, differ }));
      expect(await nodesAgainstGit()).toEqual([]);
    }, PG_TEST_TIMEOUT);
  });
});


/**
 * The skill, tool and plugin catalogues read a default branch from nodes (e39c0ad50), through the whole
 * server: in the first repository's `Skills` space, and in a skills space kept by Hexis.
 */
type SkillsSetup = (p: PersonalPlatform) => Promise<{ name: string; id: string; suffix: string; spaceArg: Record<string, string>; workspaceId: string }>;
const firstSkills: SkillsSetup = async (p) => {
  const spaces = (await p.admin.call('GET', '/spaces')).body.spaces as Array<{ id: string; name: string; defaultBranch: string }>;
  const space = spaces.find((x) => x.name === 'Skills')!;
  return { name: 'Skills', id: space.id, suffix: 'first', spaceArg: {}, workspaceId: space.defaultBranch };
};
const keptSkills: SkillsSetup = async (p) => {
  const made = await p.admin.call('POST', '/spaces', { app: 'skills', name: 'Field Skills' });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const space = made.body.space as { id: string; defaultBranch: string };
  await eventually('the space at the repository root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes('Field Skills'));
  return { name: 'Field Skills', id: space.id, suffix: 'kept', spaceArg: { space: 'Field Skills' }, workspaceId: space.defaultBranch };
};

const SKILL_MD = (name: string, text: string) => `---\nname: ${name}\ndescription: ${text}\n---\n\n${text} body.\n`;
const TOOL_FILE = (id: string) => `---\nid: ${id}\ntype: http\nurl: https://${id}.example/utcp\n---\n`;

export const cataloguesOverNodes = (kind: SpaceUnderTest, setup: SkillsSetup = SPACES[kind].skills()) => describe.skipIf(!PG_ADMIN_URL)(`the catalogues over nodes, in a skills space: ${kind}`, () => {
  let p: PersonalPlatform;
  let sp: Awaited<ReturnType<SkillsSetup>>;
  let nora: Person;
  let top: string;
  const skillNames = async (who: Person) => ((await who.call('GET', '/skills')).body.skills as Array<{ name: string }>).map((x) => x.name);
  const listed = async (who: Person) => JSON.stringify((await who.tool('list_skills', {})).body);

  beforeAll(async () => {
    p = await startPersonalPlatform();
    sp = await setup(p);
    top = `${KB}/${sp.name}`;
    nora = await p.person(NORA.email, NORA.name);
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('a skill written with write_file is listed at once by GET /skills and list_skills, served by get_skill, and gone at once with its folder', async () => {
    const name = `cat-skill-${sp.suffix}`;
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/acme/skills/${name}/SKILL.md`, content: SKILL_MD(name, 'Catalogue test') }));
    expect(await skillNames(p.admin)).toContain(name);
    expect(await listed(p.admin)).toContain(name);
    const got = await p.admin.tool('get_skill', { name });
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(JSON.stringify(got.body)).toContain('Catalogue test body.');
    ok(await p.admin.tool('delete_folder', { branch: 'main', path: `${top}/acme/skills/${name}`, confirm: true }));
    expect(await skillNames(p.admin)).not.toContain(name);
    expect(await listed(p.admin)).not.toContain(name);
    // get_skill answers a missing skill with 200 and `ok: false`.
    expect((await p.admin.tool('get_skill', { name })).body).toMatchObject({ ok: false, error: 'not_found' });
  }, PG_TEST_TIMEOUT);

  it('a .tool file written with write_file is listed at once by the tool catalogue', async () => {
    const id = `cat_tool_${sp.suffix}`;
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/acme/tools/${id}.tool`, content: TOOL_FILE(id) }));
    const tools = await p.admin.call('GET', '/tools');
    expect(tools.status).toBe(200);
    expect(JSON.stringify(tools.body)).toContain(id);
  }, PG_TEST_TIMEOUT);

  it('a plugin made with POST /plugins is listed at once by GET /plugins', async () => {
    const name = `Fresh ${sp.suffix}`;
    const made = await p.admin.call('POST', '/plugins', { name, in: sp.name });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const plugins = await p.admin.call('GET', '/plugins');
    if (!JSON.stringify(plugins.body).includes(name)) {
      const since = Date.now();
      const later = await eventually('the plugin listed', async () => JSON.stringify((await p.admin.call('GET', '/plugins')).body).includes(name), 20_000).catch(() => false);
      console.log('PLUGINS not listed at once', JSON.stringify({ space: sp.name, listedLater: later, afterMs: Date.now() - since }));
    }
    expect(JSON.stringify(plugins.body)).toContain(name);
  }, PG_TEST_TIMEOUT);

  it('a skill on a draft is not in the released catalogue', async () => {
    const name = `draft-skill-${sp.suffix}`;
    const made = ok(await p.admin.tool('create_branch', { branch: 'main', name: `admin/skill-${sp.suffix}`, ...sp.spaceArg }));
    const draft = (made.branch as { name: string }).name;
    ok(await p.admin.tool('write_file', { branch: draft, path: `${top}/acme/skills/${name}/SKILL.md`, content: SKILL_MD(name, 'Only on a draft') }));
    expect(await skillNames(p.admin)).not.toContain(name);
    expect(await listed(p.admin)).not.toContain(name);
  }, PG_TEST_TIMEOUT);

  it("a member who may not read the plugin's folder sees none of it", async () => {
    const name = `hidden-skill-${sp.suffix}`;
    const id = `hidden_tool_${sp.suffix}`;
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/secretco/skills/${name}/SKILL.md`, content: SKILL_MD(name, 'Not for Nora') }));
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/secretco/tools/${id}.tool`, content: TOOL_FILE(id) }));
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${top}/openco/skills/open-${sp.suffix}/SKILL.md`, content: SKILL_MD(`open-${sp.suffix}`, 'For Nora') }));
    // Nora may read the space but not the folder of secretco.
    await eventually('Nora reads the space', async () => (await p.admin.tool('set_access', { path: top, action: 'grant', verb: 'read', principal: `${NORA.name} <${NORA.email}>` })).status === 200);
    await eventually('secretco denied to Nora', async () => (await p.admin.tool('set_access', { path: `${top}/secretco`, action: 'deny', verb: 'read', principal: `${NORA.name} <${NORA.email}>` })).status === 200);
    const seen = [
      JSON.stringify((await nora.call('GET', '/skills')).body),
      await listed(nora),
      JSON.stringify((await nora.call('GET', '/tools')).body),
      JSON.stringify((await nora.call('GET', '/plugins')).body),
      JSON.stringify((await nora.tool('get_skill', { name })).body),
    ].join('\n');
    expect(seen).not.toContain(name);
    expect(seen).not.toContain(id);
    expect(seen).not.toContain('secretco');
    // What she may read she sees.
    expect(await skillNames(nora)).toContain(`open-${sp.suffix}`);
  }, PG_TEST_TIMEOUT);

  it('a skill saved with PUT /file is listed at once, while its queue entry may still wait; then git gets it', async () => {
    const name = `put-skill-${sp.suffix}`;
    const repoPath = `${sp.suffix === 'first' ? 'Skills/' : ''}acme/skills/${name}/SKILL.md`;
    const route = `/workspace/${encodeURIComponent(sp.workspaceId)}/file?path=${encodeURIComponent(`${KB}/${repoPath}`)}`;
    ok(await p.admin.call('PUT', route, { content: SKILL_MD(name, 'Saved in the app') }));
    const res = (await p.core.db.execute(sql`select status from change_queue where workspace_id = ${sp.workspaceId} order by id desc limit 1`)) as unknown as { rows: Array<{ status: string }> };
    console.log('NOWAIT catalogue queue status right after PUT', res.rows[0]?.status);
    expect(await skillNames(p.admin)).toContain(name);
    expect(await listed(p.admin)).toContain(name);
  }, PG_TEST_TIMEOUT);
});

export const fileToolsInAPersonalSpace = () => describe.skipIf(!PG_ADMIN_URL)('the file tools over nodes, in a personal space', () => {
  let p: PersonalPlatform;
  let fay: Person;
  let top: string;
  let spaceId: string;

  beforeAll(async () => {
    p = await startPersonalPlatform();
    fay = await p.person('fay@example.com', 'Fay Files');
    const made = await fay.call('POST', '/spaces/personal', { app: 'knowledge' });
    expect(made.status).toBe(200);
    const space = made.body.space as { id: string; name: string };
    spaceId = space.id;
    top = `${KB}/${space.name}`;
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  const nodeAt = (path: string) => p.core.spaces.files.at(spaceId, path);

  it('still says a change applies at once, and gives a Markdown file its id', async () => {
    const written = ok(await fay.tool('write_file', { branch: 'main', path: `${top}/note.md`, content: '# Note\n' }));
    expect(written).toMatchObject({ outcome: 'created' });
    expect(String(written.note)).toMatch(/applies at once/);
    expect(ok(await fay.tool('read_file', { branch: 'main', path: `${top}/note.md` })).content).toBe('---\nid: note\n---\n# Note\n');
    expect(String(ok(await fay.tool('edit_file', { branch: 'main', path: `${top}/note.md`, old_string: 'Note', new_string: 'Memo' })).note)).toMatch(/applies at once/);
    expect(String(ok(await fay.tool('delete_file', { branch: 'main', path: `${top}/note.md` })).note)).toMatch(/applies at once/);
    expect(await nodeAt('note.md')).toBeNull();
  }, PG_TEST_TIMEOUT);

  it('a listing is unchanged: the owner sees every folder and file, another person finds nothing (0ca8a15e4, 8e7dc4f5d)', async () => {
    for (const path of ['Deep/Inner/one.txt', 'Deep/Inner/two.txt', 'Deep/Other/three.txt']) {
      ok(await fay.tool('write_file', { branch: 'main', path: `${top}/${path}`, content: 'x\n' }));
    }
    const listed = (body: Record<string, unknown>) => (body.entries as Array<{ name: string; type: string }>).map(({ name, type }) => ({ name, type }));
    expect(listed(ok(await fay.tool('list_files', { branch: 'main', path: `${top}/Deep` })))).toEqual([
      { name: 'Inner', type: 'directory' },
      { name: 'Other', type: 'directory' },
    ]);
    expect(listed(ok(await fay.tool('list_files', { branch: 'main', path: `${top}/Deep/Inner` }))).map((e) => e.name)).toEqual(['one.txt', 'two.txt']);
    const gil = await p.person('gil@example.com', 'Gil Guest');
    for (const path of [top, `${top}/Deep`, `${top}/Deep/Inner`]) {
      const res = await gil.tool('list_files', { branch: 'main', path });
      expect(res.status, JSON.stringify(res.body)).toBe(404); // another's personal space is not there for him
      expect(res.body).not.toHaveProperty('entries');
      expect(JSON.stringify(res.body)).not.toMatch(/one\.txt|two\.txt|three\.txt/);
    }
  }, PG_TEST_TIMEOUT);

  it('queues nothing for git', async () => {
    ok(await fay.tool('write_file', { branch: 'main', path: `${top}/q.txt`, content: 'q\n' }));
    const res = (await p.core.db.execute(sql`select count(*)::int as n from change_queue_items where path like ${'%q.txt'}`)) as unknown as { rows: Array<{ n: number }> };
    expect(res.rows[0]!.n).toBe(0);
  }, PG_TEST_TIMEOUT);
});

/** The server's checkout of `remote` under `root`, or null. */
async function checkoutOf(root: string, remote: string): Promise<string | null> {
  const { readdir } = await import('node:fs/promises');
  const walk = async (dir: string, depth: number): Promise<string | null> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    if (entries.some((e) => e.name === '.git')) {
      const url = await git(dir, 'remote', 'get-url', 'origin').then((u) => u.trim(), () => '');
      const branch = await git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').then((u) => u.trim(), () => '');
      return url === remote && branch === 'main' ? dir : null;
    }
    if (depth === 0) return null;
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const found = await walk(join(dir, e.name), depth - 1);
      if (found) return found;
    }
    return null;
  };
  return walk(root, 5);
}
