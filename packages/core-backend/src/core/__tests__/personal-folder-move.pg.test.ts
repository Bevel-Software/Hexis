import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { setLogger } from '../../shared/logging.js';
import type { ILogger, LogFields } from '../../shared/logger.contract.js';
import { KB, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * A person's old personal folder moves into the personal space made for
 * them (D121), through the whole server, with real git and a scratch
 * Postgres. Before spaces, a person kept a personal plugin at
 * `Plugins/personal/<email part>-<id>/` (or, older, `Plugins/personal-<id>/`)
 * and a personal knowledge folder at `KnowledgeBase/personal/<leaf>/`, each
 * private to them. The first time their personal space of that app is MADE,
 * the text files below the folder go into it at the same paths and the folder
 * is removed from the default branch in one commit. A folder holding a file
 * that is not text, or an `mcp.json`, stays exactly as it was. The old folders
 * are made here as the server made them: through the routes that still make
 * them, with their private rules.
 */

const run = promisify(execFile);

/** Every log line, as the sink is given it, while the suite runs. */
interface Line {
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  fields: LogFields;
}
const lines: Line[] = [];
function recording(sink: ILogger, bindings: LogFields = {}): ILogger {
  const at = (level: Line['level']) => (message: string, fields?: LogFields) => {
    lines.push({ level, message, fields: { ...bindings, ...fields } });
    sink[level](message, fields);
  };
  return {
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
    child: (more) => recording(sink.child(more), { ...bindings, ...more }),
  };
}

/** Record every log line from now on; answers what puts the sink back. */
function record(): () => void {
  const sink = setLogger({} as ILogger);
  setLogger(recording(sink));
  return () => void setLogger(sink);
}

/** `check` until it answers something truthy, for up to `ms`. */
async function eventually<T>(what: string, check: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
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

const SKILL = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n\nDo the thing.\n`;
const TOOL = (name: string) => `${JSON.stringify({ name, description: `The ${name} tool.`, call: { url: 'https://example.com/api' } }, null, 2)}\n`;
/** A PNG's first bytes: a NUL in them makes the file not text. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);

interface Space {
  id: string;
  name: string;
  app: string;
  kind: string;
}

describe.skipIf(!PG_ADMIN_URL)('an old personal folder moves into the personal space made for it', () => {
  let p: PersonalPlatform;
  /** The server's checkout of the default branch: the repository root. */
  let repo: string;
  let restoreLogger: () => void;
  let pluginsSpaceId: string;

  const git = async (...args: string[]) => (await run('git', args, { cwd: repo, maxBuffer: 16 * 1024 * 1024 })).stdout;
  const head = async () => (await git('rev-parse', 'HEAD')).trim();
  const status = async () => git('status', '--porcelain', '--untracked-files=all');

  /** Every file below `folder` of the checkout, by its path in it, with its bytes; null when the folder is not there. */
  const tree = async (folder: string): Promise<Record<string, string> | null> => {
    const dir = join(repo, ...folder.split('/'));
    const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => null);
    if (entries === null) return null;
    const out: Record<string, string> = {};
    for (const e of entries) {
      if (!e.isFile()) continue;
      const full = join(e.parentPath, e.name);
      out[relative(dir, full).split('\\').join('/')] = (await readFile(full)).toString('base64');
    }
    return out;
  };
  const text = (files: Record<string, string>, path: string) => Buffer.from(files[path]!, 'base64').toString('utf8');

  /**
   * Wait until the server has nothing left to commit on the default branch,
   * and the checkout is clean and has stopped moving: its follow-up commits
   * (a page's id, a generated access.md) are made by now.
   */
  const settled = async () => {
    let last = '';
    await eventually('the default branch to settle', async () => {
      if (await p.core.pendingCommitsService.hasAnyForWorkspace(p.core.kb.defaultBranch)) return false;
      if ((await status()) !== '') return false;
      const now = await head();
      const same = now === last;
      last = now;
      return same;
    }, 60_000);
  };

  /** The commits made on the default branch since `from` that touch `folder`. */
  const commitsOn = async (from: string, folder: string) => (await git('log', '--format=%H', `${from}..HEAD`, '--', folder)).split('\n').filter(Boolean);

  /** Commit `files` to the default branch on the git host, as someone outside the server would, and wait for the server to have them. */
  const onTheHost = async (files: Record<string, string | Buffer>) => {
    await settled();
    const clone = await mkdtemp(join(tmpdir(), 'personal-move-host-'));
    try {
      await run('git', ['clone', '-q', p.repository, clone]);
      for (const [file, content] of Object.entries(files)) {
        await mkdir(dirname(join(clone, file)), { recursive: true });
        await writeFile(join(clone, file), content);
      }
      await run('git', ['add', '.'], { cwd: clone });
      await run('git', ['-c', 'user.name=Test', '-c', 'user.email=admin@example.com', 'commit', '-qm', 'Add files on the host'], { cwd: clone });
      await run('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: clone });
    } finally {
      await rm(clone, { recursive: true, force: true });
    }
    await eventually('the host commit in the checkout', async () => {
      await p.admin.call('POST', `/spaces/${pluginsSpaceId}/sync`);
      for (const file of Object.keys(files)) {
        if ((await readFile(join(repo, file)).catch(() => null)) === null) return false;
      }
      return true;
    });
    await settled();
  };

  /** The person's old personal plugin, made as the server made it, holding `files` (path in it → text). */
  const oldPlugin = async (who: Person, files: Record<string, string>): Promise<string> => {
    const made = ok(await who.toolAt('/plugins/personal', {}));
    const folder = made.path as string;
    for (const [file, content] of Object.entries(files)) {
      ok(await who.tool('write_file', { branch: 'main', path: `${KB}/${folder}/${file}`, content, mode: 'overwrite' }));
    }
    // The rules the folder was made with are written back as its access.md, in a commit of their own.
    await eventually(`the access.md of ${folder}`, () => git("cat-file", "-e", `HEAD:${folder}/access.md`).then(() => true));
    await settled();
    return folder;
  };

  /** The person's old personal knowledge folder, made as the server made it, holding `files`. */
  const oldKnowledge = async (who: Person, files: Record<string, string>): Promise<string> => {
    const made = ok(await who.toolAt('/knowledge/personal', {}));
    const folder = made.path as string;
    for (const [file, content] of Object.entries(files)) {
      ok(await who.tool('write_file', { branch: 'main', path: `${KB}/${folder}/${file}`, content, mode: 'overwrite' }));
    }
    // The rules the folder was made with are written back as its access.md, in a commit of their own.
    await eventually(`the access.md of ${folder}`, () => git("cat-file", "-e", `HEAD:${folder}/access.md`).then(() => true));
    await settled();
    return folder;
  };

  const makeSpace = async (who: Person, app: 'knowledge' | 'skills'): Promise<Space> => {
    const space = ok(await who.call('POST', '/spaces/personal', { app })).space as Space;
    expect(space).toMatchObject({ app, kind: 'personal' });
    return space;
  };

  /** What the person reads at `path` of their space through `read_file`, or the status it answered. */
  const readIn = async (who: Person, space: Space, path: string): Promise<string | number> => {
    const res = await who.tool('read_file', { branch: 'main', path: `${KB}/${space.name}/${path}` });
    return res.status === 200 ? (res.body.content as string) : res.status;
  };

  /** Every file path of the space, from its nodes. */
  const filesOf = async (space: Space): Promise<string[]> => {
    const all: string[] = [];
    const walk = async (who: Person, at: string): Promise<void> => {
      const listed = ok(await who.tool('list_files', { branch: 'main', path: at })).entries as Array<{ name: string; type: string }>;
      for (const e of listed) {
        if (e.type === 'directory') await walk(who, `${at}/${e.name}`);
        else all.push(`${at}/${e.name}`.slice(`${KB}/${space.name}/`.length));
      }
    };
    await walk(ownerOf.get(space.id)!, `${KB}/${space.name}`);
    return all.sort();
  };
  const ownerOf = new Map<string, Person>();
  const spaceOf = async (who: Person, app: 'knowledge' | 'skills') => {
    const space = await makeSpace(who, app);
    ownerOf.set(space.id, who);
    return space;
  };

  const skillsOf = async (who: Person) => ok(await who.tool('list_skills', {})).skills as Array<{ name: string; path: string }>;
  const linesSince = (from: number) => lines.slice(from);

  /** Bob keeps an old personal plugin and knowledge folder through every test, and makes no space. */
  let bob: Person;
  let bobPlugin: string;
  let bobKnowledge: string;
  let bobBefore: { plugin: Record<string, string> | null; knowledge: Record<string, string> | null; head: string };

  beforeAll(async () => {
    restoreLogger = record();
    p = await startPersonalPlatform();
    repo = join(await p.core.workspaceService.getWorkspacePath(p.core.kb.defaultBranch), KB);
    pluginsSpaceId = ((ok(await p.admin.call('GET', '/spaces')).spaces as Space[]).find((s) => s.name === 'Plugins'))!.id;
    bob = await p.person('bob@example.com', 'Bob Keeps');
    bobPlugin = await oldPlugin(bob, { 'skills/bobs-secret/SKILL.md': SKILL('bobs-secret', 'Only for Bob'), 'tools/bob.tool': TOOL('bob') });
    bobKnowledge = await oldKnowledge(bob, { 'Bob Diary.md': '---\nid: bob-diary\n---\n# Bob only\n' });
    bobBefore = { plugin: await tree(bobPlugin), knowledge: await tree(bobKnowledge), head: await head() };
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    restoreLogger?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);
  afterEach(async () => {
    // Bob's folders are never touched by anybody else's move.
    expect(await tree(bobPlugin)).toEqual(bobBefore.plugin);
    expect(await tree(bobKnowledge)).toEqual(bobBefore.knowledge);
    expect(await commitsOn(bobBefore.head, bobPlugin)).toEqual([]);
    expect(await commitsOn(bobBefore.head, bobKnowledge)).toEqual([]);
    expect((await skillsOf(bob)).map((s) => s.name)).toContain('bobs-secret');
  }, PG_TEST_TIMEOUT);

  /**
   * The old folder at `folder` was removed in ONE commit on the default
   * branch since `from`: the commit deletes every file git had below it and
   * nothing else, it is gone from the checkout, and the git host has it.
   */
  const removedInOneCommit = async (from: string, folder: string, tracked: string[]) => {
    await settled();
    const commits = await commitsOn(from, folder);
    expect(commits, `commits on ${folder}`).toHaveLength(1);
    const changed = (await git('show', '--format=', '--name-status', '--no-renames', commits[0]!)).split('\n').filter(Boolean);
    expect(changed.sort()).toEqual(tracked.map((file) => `D\t${folder}/${file}`).sort());
    expect(await tree(folder)).toBeNull();
    await expect(git('cat-file', '-e', `HEAD:${folder}`)).rejects.toThrow();
    const onHost = (await run('git', ['rev-parse', 'main'], { cwd: p.repository })).stdout.trim();
    expect(onHost).toBe(await head());
  };
  const trackedBelow = async (folder: string) => (await git('ls-files', '--', folder)).split('\n').filter(Boolean).map((f) => f.slice(folder.length + 1));

  it('moves a personal plugin into the personal Skills and Tools space, removes the old folder in one commit, and keeps the skill listed for its owner alone', async () => {
    const ana = await p.person('ana@example.com', 'Ana Moves');
    const folder = await oldPlugin(ana, {
      'skills/ana-notes/SKILL.md': SKILL('ana-notes', 'Ana takes notes'),
      'skills/ana-notes/reference.md': '# Reference\n',
      'tools/weather.tool': TOOL('weather'),
    });
    expect(folder).toMatch(/^Plugins\/personal\/ana-/);
    const before = await tree(folder);
    const tracked = await trackedBelow(folder);
    expect(tracked).toEqual(expect.arrayContaining(['plugin.json', 'access.md', 'skills/ana-notes/SKILL.md', 'tools/weather.tool']));
    expect((await skillsOf(ana)).find((s) => s.name === 'ana-notes')?.path).toBe(`${folder}/skills/ana-notes`);
    const from = await head();
    const mark = lines.length;

    const space = await spaceOf(ana, 'skills');

    // At the same paths, with the bytes the folder held; its manifest and access file stay behind.
    expect(await filesOf(space)).toEqual(['skills/ana-notes/SKILL.md', 'skills/ana-notes/reference.md', 'tools/weather.tool']);
    for (const file of ['skills/ana-notes/SKILL.md', 'skills/ana-notes/reference.md', 'tools/weather.tool']) {
      expect(await readIn(ana, space, file), file).toBe(text(before!, file));
    }
    await removedInOneCommit(from, folder, tracked);
    expect(linesSince(mark).filter((l) => l.level === 'warn' && l.fields.module === 'spaces')).toEqual([]);
    expect(linesSince(mark).map((l) => l.message)).toContain(`moved 3 file(s) from "${folder}" into the personal space "${space.name}".`);

    // Still listed for her, now from the space; nobody else sees it, Admin included.
    expect((await skillsOf(ana)).filter((s) => s.name === 'ana-notes').map((s) => s.path)).toEqual([`${space.name}/skills/ana-notes`]);
    for (const other of [bob, p.admin]) {
      expect((await skillsOf(other)).map((s) => s.name)).not.toContain('ana-notes');
      expect(await readIn(other, space, 'skills/ana-notes/SKILL.md')).toBe(404);
      expect(await readIn(other, space, 'tools/weather.tool')).toBe(404);
    }
  }, PG_TEST_TIMEOUT);

  it('a second call, with the space there, moves nothing and changes nothing, also when an old folder is there again', async () => {
    const cleo = await p.person('cleo@example.com', 'Cleo Twice');
    await oldPlugin(cleo, { 'skills/first/SKILL.md': SKILL('first', 'The first one') });
    const space = await spaceOf(cleo, 'skills');
    await settled();
    const inSpace = await filesOf(space);
    expect(inSpace).toEqual(['skills/first/SKILL.md']);

    // The old route makes a personal plugin again; the space is not made again, so it stays.
    const folder = await oldPlugin(cleo, { 'skills/second/SKILL.md': SKILL('second', 'The second one') });
    const before = await tree(folder);
    const from = await head();
    const mark = lines.length;
    const again = ok(await cleo.call('POST', '/spaces/personal', { app: 'skills' })).space as Space;
    expect(again.id).toBe(space.id);
    await settled();
    expect(await head()).toBe(from);
    expect(await tree(folder)).toEqual(before);
    expect(await status()).toBe('');
    expect(await filesOf(space)).toEqual(inSpace);
    expect(linesSince(mark).filter((l) => /moved|stays where it is|could not be moved/.test(l.message))).toEqual([]);

    // The my_plugin tool answers the same space, and moves nothing either.
    const tool = ok(await cleo.toolAt('/plugins/personal-space', {}));
    expect(tool).toMatchObject({ path: space.name, created: false });
    await settled();
    console.log(`[personal-folder-move] second: ${await git("log", "--stat", "--format=%h %an %s", `${from}..HEAD`)}`);
    expect(await head()).toBe(from);
    expect(await tree(folder)).toEqual(before);
  }, PG_TEST_TIMEOUT);

  it('moves a personal plugin of the older personal-<id> layout', async () => {
    const dan = await p.person('dan@example.com', 'Dan Older');
    const folder = `Plugins/personal-${dan.id}`;
    await onTheHost({
      [`${folder}/plugin.json`]: `${JSON.stringify({ name: `personal-${dan.id}` })}\n`,
      [`${folder}/skills/dan-old/SKILL.md`]: SKILL('dan-old', 'From before the personal folder'),
      [`${folder}/tools/dan.tool`]: TOOL('dan'),
    });
    const before = await tree(folder);
    const tracked = await trackedBelow(folder);
    const from = await head();

    const space = await spaceOf(dan, 'skills');

    expect(await filesOf(space)).toEqual(['skills/dan-old/SKILL.md', 'tools/dan.tool']);
    for (const file of ['skills/dan-old/SKILL.md', 'tools/dan.tool']) expect(await readIn(dan, space, file), file).toBe(text(before!, file));
    await removedInOneCommit(from, folder, tracked);
    expect((await skillsOf(dan)).filter((s) => s.name === 'dan-old').map((s) => s.path)).toEqual([`${space.name}/skills/dan-old`]);
    expect((await skillsOf(bob)).map((s) => s.name)).not.toContain('dan-old');
    expect(await readIn(bob, space, 'skills/dan-old/SKILL.md')).toBe(404);
  }, PG_TEST_TIMEOUT);

  it('moves a personal knowledge folder into the personal Knowledge space', async () => {
    const eve = await p.person('eve@example.com', 'Eve Pages');
    const folder = await oldKnowledge(eve, {
      'Plan.md': '---\nid: eve-plan\n---\n# Plan\n',
      'Notes/Deep.md': '---\nid: eve-deep\n---\n# Deep\n',
    });
    const before = await tree(folder);
    const tracked = await trackedBelow(folder);
    expect(tracked).toEqual(expect.arrayContaining(['.gitkeep', 'access.md', 'Plan.md', 'Notes/Deep.md']));
    const from = await head();

    const space = await spaceOf(eve, 'knowledge');

    expect(await filesOf(space)).toEqual(['Notes/Deep.md', 'Plan.md']);
    for (const file of ['Plan.md', 'Notes/Deep.md']) expect(await readIn(eve, space, file), file).toBe(text(before!, file));
    await removedInOneCommit(from, folder, tracked);
    expect(await readIn(bob, space, 'Plan.md')).toBe(404);
    expect(await readIn(p.admin, space, 'Plan.md')).toBe(404);
  }, PG_TEST_TIMEOUT);

  it('moves a personal knowledge folder when the my_knowledge_folder tool makes the space', async () => {
    const fay = await p.person('fay@example.com', 'Fay Tool');
    const folder = await oldKnowledge(fay, { 'Fay.md': '---\nid: fay-page\n---\n# Fay\n' });
    const before = await tree(folder);
    const tracked = await trackedBelow(folder);
    const from = await head();

    const answer = ok(await fay.toolAt('/knowledge/personal-space', {}));
    expect(answer).toMatchObject({ created: true });
    const space = ((ok(await fay.call('GET', '/spaces?app=knowledge')).spaces as Space[]).find((s) => s.kind === 'personal' && s.name === answer.path))!;
    ownerOf.set(space.id, fay);

    expect(await filesOf(space)).toEqual(['Fay.md']);
    expect(await readIn(fay, space, 'Fay.md')).toBe(text(before!, 'Fay.md'));
    await removedInOneCommit(from, folder, tracked);
  }, PG_TEST_TIMEOUT);

  it('moves a personal plugin when the my_plugin tool makes the space', async () => {
    const gil = await p.person('gil@example.com', 'Gil Tool');
    const folder = await oldPlugin(gil, { 'skills/gil-skill/SKILL.md': SKILL('gil-skill', 'Gil does it') });
    const tracked = await trackedBelow(folder);
    const from = await head();

    const answer = ok(await gil.toolAt('/plugins/personal-space', {}));
    expect(answer).toMatchObject({ created: true });
    const space = ((ok(await gil.call('GET', '/spaces?app=skills')).spaces as Space[]).find((s) => s.kind === 'personal' && s.name === answer.path))!;
    ownerOf.set(space.id, gil);

    expect(await filesOf(space)).toEqual(['skills/gil-skill/SKILL.md']);
    await removedInOneCommit(from, folder, tracked);
    expect((await skillsOf(gil)).filter((s) => s.name === 'gil-skill').map((s) => s.path)).toEqual([`${space.name}/skills/gil-skill`]);
  }, PG_TEST_TIMEOUT);

  describe('a folder holding something a personal space cannot keep stays exactly as it was', () => {
    const staysAsItWas = async (who: Person, folder: string, inTheWay: string) => {
      const before = await tree(folder);
      const from = await head();
      const listed = (await skillsOf(who)).filter((s) => s.path.startsWith(`${folder}/`)).map((s) => s.name);
      expect(listed.length).toBeGreaterThan(0);
      const mark = lines.length;

      const space = await spaceOf(who, 'skills');

      await settled();
      expect(await head()).toBe(from);
      expect(await status()).toBe('');
      expect(await tree(folder)).toEqual(before);
      expect(await filesOf(space)).toEqual([]);
      // It goes on working where it is.
      expect((await skillsOf(who)).filter((s) => s.path.startsWith(`${folder}/`)).map((s) => s.name)).toEqual(listed);
      const warned = linesSince(mark).filter((l) => l.level === 'warn' && l.fields.module === 'spaces').map((l) => l.message);
      expect(warned).toEqual([`"${folder}" stays where it is: a personal space cannot keep ${inTheWay}.`]);
    };

    it('an mcp.json', async () => {
      const hal = await p.person('hal@example.com', 'Hal Servers');
      const folder = await oldPlugin(hal, {
        'skills/hal-skill/SKILL.md': SKILL('hal-skill', 'Hal has a server'),
        'mcp.json': `${JSON.stringify({ mcpServers: { local: { command: 'echo' } } })}\n`,
      });
      await staysAsItWas(hal, folder, 'mcp.json');
    }, PG_TEST_TIMEOUT);

    it('a file that is not text', async () => {
      const ivy = await p.person('ivy@example.com', 'Ivy Pictures');
      const folder = await oldPlugin(ivy, { 'skills/ivy-skill/SKILL.md': SKILL('ivy-skill', 'Ivy has a picture') });
      await onTheHost({ [`${folder}/skills/ivy-skill/logo.png`]: PNG });
      await staysAsItWas(ivy, folder, 'skills/ivy-skill/logo.png');
    }, PG_TEST_TIMEOUT);
  });

  it('a refused removal commit puts the old folder back as it was, and the space is still made', async () => {
    const jo = await p.person('jo@example.com', 'Jo Refused');
    const folder = await oldPlugin(jo, {
      'skills/jo-skill/SKILL.md': SKILL('jo-skill', 'Jo keeps it'),
      'tools/jo.tool': TOOL('jo'),
    });
    const before = await tree(folder);
    const tracked = await trackedBelow(folder);
    const from = await head();
    // Every commit in the checkout is refused while the hook is there.
    const hooks = resolve(repo, (await git('rev-parse', '--git-path', 'hooks')).trim());
    const hook = join(hooks, 'pre-commit');
    await mkdir(hooks, { recursive: true });
    await writeFile(hook, '#!/bin/sh\necho "refused by the test" >&2\nexit 1\n');
    await chmod(hook, 0o755);
    const mark = lines.length;
    let space: Space;
    let statusAfter: string;
    try {
      space = await spaceOf(jo, 'skills');
      statusAfter = await status();
    } finally {
      await rm(hook, { force: true });
    }

    // Nothing was committed, and every file of the folder is back where it was, with its bytes.
    expect(await head()).toBe(from);
    expect(await tree(folder)).toEqual(before);
    expect((await git('ls-tree', '-r', '--name-only', 'HEAD', '--', folder)).split('\n').filter(Boolean).map((f) => f.slice(folder.length + 1)).sort()).toEqual(tracked.sort());
    const warned = linesSince(mark).filter((l) => l.level === 'warn' && l.fields.module === 'spaces').map((l) => l.message);
    expect(warned).toEqual([`what "${space!.name}" held before spaces could not be moved into it:`]);
    // OBSERVED (reported, not a fault: nothing is lost): the files were written into the space before
    // the commit was refused, so they are in both places; and git still holds the folder's files
    // staged as deleted, beside the same files on disk, until a later change of the branch clears it.
    console.log(`[personal-folder-move] after a refused commit: git status ${JSON.stringify(statusAfter!)}`);
    const inSpace = await filesOf(space!);
    expect(inSpace).toEqual(['skills/jo-skill/SKILL.md', 'tools/jo.tool']);
    for (const file of inSpace) expect(await readIn(jo, space!, file)).toBe(text(before!, file));
    // The old folder goes on working where it is.
    expect((await skillsOf(jo)).filter((s) => s.name === 'jo-skill').map((s) => s.path)).toEqual([`${folder}/skills/jo-skill`]);

    // The next changes of the default branch (a save elsewhere, a save in the folder, a merged change request) do not take the folder away.
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/After.md`, content: '---\nid: after\n---\n# After\n' }));
    ok(await jo.tool('write_file', { branch: 'main', path: `${KB}/${folder}/skills/jo-skill/SKILL.md`, content: SKILL('jo-skill', 'Jo keeps it, edited'), mode: 'overwrite' }));
    ok(await p.admin.tool('create_branch', { branch: 'main', name: 'after-refusal', space: 'KnowledgeBase' }));
    ok(await p.admin.tool('write_file', { branch: 'after-refusal', path: `${KB}/KnowledgeBase/Draft.md`, content: '---\nid: draft\n---\n# Draft\n' }));
    const cr = await eventually('a change request with the draft page', async () => {
      const opened = await p.admin.tool('open_change_request', { sourceBranch: 'after-refusal', targetBranch: 'main', title: 'After the refusal', space: 'KnowledgeBase' });
      return opened.status === 200 && (opened.body.files as unknown[]).length > 0 ? opened.body : null;
    });
    expect(ok(await p.admin.tool('merge_change_request', { number: cr.number, bypass: true }))).toMatchObject({ outcome: { kind: 'merged' } });
    await eventually('the merge on the git host', async () => (await git('cat-file', '-e', 'HEAD:KnowledgeBase/Draft.md').then(() => true)));
    await settled();
    expect(await tree(folder)).not.toBeNull();
    expect(await commitsOn(from, folder).then(async (shas) => {
      const deleted: string[] = [];
      for (const sha of shas) deleted.push(...(await git('show', '--format=', '--name-status', '--no-renames', sha)).split('\n').filter((l) => l.startsWith('D')));
      return deleted;
    })).toEqual([]);
    for (const file of tracked) {
      await expect(git('cat-file', '-e', `HEAD:${folder}/${file}`), file).resolves.toBeDefined();
      await expect(run('git', ['cat-file', '-e', `main:${folder}/${file}`], { cwd: p.repository }), `${file} on the host`).resolves.toBeDefined();
    }
    expect((await skillsOf(jo)).filter((s) => s.name === 'jo-skill').map((s) => s.path)).toEqual([`${folder}/skills/jo-skill`]);
  }, PG_TEST_TIMEOUT);
});

describe.skipIf(!PG_ADMIN_URL)('a personal space made where there is no old personal folder', () => {
  const quiet = async (existing: boolean) => {
    const restore = record();
    const p = await startPersonalPlatform({ existing });
    try {
      const kim = await p.person('kim@example.com', 'Kim Fresh');
      const mark = lines.length;
      for (const app of ['knowledge', 'skills'] as const) {
        const made = await kim.call('POST', '/spaces/personal', { app });
        expect(made.status, JSON.stringify(made.body)).toBe(200);
        expect(made.body.space).toMatchObject({ app, kind: 'personal' });
      }
      const said = lines.slice(mark);
      expect(said.filter((l) => l.level === 'warn' || l.level === 'error').map((l) => `${String(l.fields.module)}: ${l.message}`)).toEqual([]);
      expect(said.filter((l) => /moved \d+ file|stays where it is/.test(l.message))).toEqual([]);
    } finally {
      await p.stop();
      restore();
    }
  };

  afterAll(dropScratchDatabases, PG_TEST_TIMEOUT);

  it('in a deployment that has the old folders, for a person who kept nothing in them', () => quiet(true), PG_TEST_TIMEOUT);
  it('in a deployment that started with spaces', () => quiet(false), PG_TEST_TIMEOUT);
});
