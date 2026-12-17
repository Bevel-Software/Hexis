import { sql } from 'drizzle-orm';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { setLogger } from '../../shared/logging.js';
import { workspaceIdForBranch } from '../../shared/workspace-id.js';
import type { ILogger, LogFields } from '../../shared/logger.contract.js';
import { personalFolderLeaf, personalPluginFolderName, pluginManifestName, renderPluginManifest } from '@bevel-software/platform-shared';
import { seedFolderRules } from '../../modules/plugins/index.js';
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
 * that is not text, or an `mcp.json`, stays exactly as it was.
 *
 * No route makes an old folder any more (8ca490cb6), on purpose. The old state
 * is fixture set-up: the folder is committed on the git host, and its private
 * rules are written with `seedFolderRules`, the rules the removed routes wrote
 * on its node. Everything after goes through public routes and tools.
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
  let knowledgeSpaceId: string;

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
      if ((await p.core.changeQueue.pendingCount(workspaceIdForBranch(p.core.kb.landingBranch))) > 0) return false;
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
      for (const id of [pluginsSpaceId, knowledgeSpaceId]) await p.admin.call('POST', `/spaces/${id}/sync`);
      for (const file of Object.keys(files)) {
        if ((await readFile(join(repo, file)).catch(() => null)) === null) return false;
      }
      return true;
    });
    await settled();
  };

  /** Display names by person, for the rules a folder names its owner in. */
  const names = new Map<string, string>();
  const person = async (email: string, name: string): Promise<Person> => {
    const who = await p.person(email, name);
    names.set(who.id, name);
    return who;
  };

  /**
   * An old personal folder of `who`, as the removed routes left it: at
   * `<root>/personal/<email part>-<id>/`, holding `first` and `files`,
   * committed on the git host, with the private rules those routes wrote on
   * its node (its owner reads, writes and owns it; everyone else is denied
   * read). The server writes the rules back as the folder's access.md.
   */
  const oldFolder = async (who: Person, root: 'Plugins' | 'KnowledgeBase', first: Record<string, string>, files: Record<string, string>, plugin: string | null) => {
    const spaceId = root === 'Plugins' ? pluginsSpaceId : knowledgeSpaceId;
    const leaf = personalFolderLeaf(who);
    const folder = `${root}/personal/${leaf}`;
    await onTheHost(Object.fromEntries(Object.entries({ ...first, ...files }).map(([file, content]) => [`${folder}/${file}`, content])));
    const creator = { id: who.id, email: who.email, name: names.get(who.id) ?? who.email };
    const { value: seeded, nodeIds } = await p.core.accessRules.write({ userId: who.id }, (writer) =>
      seedFolderRules(writer, { spaceId, path: `personal/${leaf}` }, creator, { plugin, isPrivate: true }),
    );
    expect(seeded, `the rules of ${folder}`).toBe(true);
    p.core.accessControl.rulesChanged(nodeIds);
    await eventually(`the access.md of ${folder}`, () => git('cat-file', '-e', `HEAD:${folder}/access.md`).then(() => true));
    await settled();
    return folder;
  };

  /** The person's old personal plugin, holding `files` (path in it → text). */
  const oldPlugin = (who: Person, files: Record<string, string>): Promise<string> => {
    const identity = personalPluginFolderName(who.id);
    return oldFolder(who, 'Plugins', { 'plugin.json': renderPluginManifest(identity) }, files, pluginManifestName(identity));
  };

  /** The person's old personal knowledge folder, holding `files`. */
  const oldKnowledge = (who: Person, files: Record<string, string>): Promise<string> => oldFolder(who, 'KnowledgeBase', { '.gitkeep': '' }, files, null);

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
    repo = join(await p.core.workspaceService.getWorkspacePath(p.core.kb.landingBranch), KB);
    const spaces = ok(await p.admin.call('GET', '/spaces')).spaces as Space[];
    pluginsSpaceId = spaces.find((s) => s.name === 'Plugins')!.id;
    knowledgeSpaceId = spaces.find((s) => s.name === 'KnowledgeBase')!.id;
    bob = await person('bob@example.com', 'Bob Keeps');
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
    const ana = await person('ana@example.com', 'Ana Moves');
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
    const cleo = await person('cleo@example.com', 'Cleo Twice');
    await oldPlugin(cleo, { 'skills/first/SKILL.md': SKILL('first', 'The first one') });
    const space = await spaceOf(cleo, 'skills');
    await settled();
    const inSpace = await filesOf(space);
    expect(inSpace).toEqual(['skills/first/SKILL.md']);

    // An old personal plugin is there again (fixture set-up); the space is not made again, so it stays.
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
    const dan = await person('dan@example.com', 'Dan Older');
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
    const eve = await person('eve@example.com', 'Eve Pages');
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
    const fay = await person('fay@example.com', 'Fay Tool');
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
    const gil = await person('gil@example.com', 'Gil Tool');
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
      // The pages it was given have no id: the id repair commits one later. Settled first, so that commit is not taken for this one.
      await settled();
      const before = await tree(folder);
      const from = await head();
      const listed = (await skillsOf(who)).filter((s) => s.path.startsWith(`${folder}/`)).map((s) => s.name);
      expect(listed.length).toBeGreaterThan(0);
      const mark = lines.length;

      const space = await spaceOf(who, 'skills');

      await settled();
      // Nothing of the folder moved, and its access.md is not written again:
      // the space's owner rule keeps the name the person has (53cc6ea49).
      const since = (await git('log', '--format=', '--name-only', `${from}..HEAD`)).split('\n').filter(Boolean);
      expect(since).toEqual([]);
      expect(await status()).toBe('');
      const withoutAccess = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).filter(([file]) => file !== 'access.md'));
      expect(withoutAccess((await tree(folder))!)).toEqual(withoutAccess(before!));
      expect(await filesOf(space)).toEqual([]);
      // It goes on working where it is.
      expect((await skillsOf(who)).filter((s) => s.path.startsWith(`${folder}/`)).map((s) => s.name)).toEqual(listed);
      const warned = linesSince(mark).filter((l) => l.level === 'warn' && l.fields.module === 'spaces').map((l) => l.message);
      expect(warned).toEqual([`"${folder}" stays where it is: a personal space cannot keep ${inTheWay}.`]);
    };

    it('an mcp.json', async () => {
      const hal = await person('hal@example.com', 'Hal Servers');
      const folder = await oldPlugin(hal, {
        'skills/hal-skill/SKILL.md': SKILL('hal-skill', 'Hal has a server'),
        'mcp.json': `${JSON.stringify({ mcpServers: { local: { command: 'echo' } } })}\n`,
      });
      await staysAsItWas(hal, folder, 'mcp.json');
    }, PG_TEST_TIMEOUT);

    it('a file that is not text', async () => {
      const ivy = await person('ivy@example.com', 'Ivy Pictures');
      const folder = await oldPlugin(ivy, { 'skills/ivy-skill/SKILL.md': SKILL('ivy-skill', 'Ivy has a picture') });
      await onTheHost({ [`${folder}/skills/ivy-skill/logo.png`]: PNG });
      await staysAsItWas(ivy, folder, 'skills/ivy-skill/logo.png');
    }, PG_TEST_TIMEOUT);
  });

  // Was pinned: the lists of holders carry no names, and get_access then
  // spelled a person by the local part of their address.
  it('get_access names a person by the name their folder\'s rules were written with, as its access.md does', async () => {
    const lu = await person('lu@example.com', 'Lu Named');
    const folder = await oldPlugin(lu, { 'skills/lu-skill/SKILL.md': SKILL('lu-skill', 'Lu keeps it') });
    expect(await git('show', `HEAD:${folder}/access.md`)).toContain('Lu Named <lu@example.com>');
    const holders = JSON.stringify(ok(await lu.tool('get_access', { path: `${KB}/${folder}` })));
    expect(holders).toContain('Lu Named <lu@example.com>');
  }, PG_TEST_TIMEOUT);

  // Was pinned: making a space wrote its owner rule under the local part of
  // their address ("lu"), and a person has one name across all their rules,
  // so get_access and the folder's access.md said "lu" from then on. Fixed in
  // 53cc6ea49 (the owner rule is written with no name). The folder stays
  // here, for its mcp.json, so its access.md is there to read after.
  it('making a personal space keeps the name a person\'s other rules hold: in get_access and in its folder\'s access.md', async () => {
    const lu = await person('lu.kept@example.com', 'Lu Named');
    const folder = await oldPlugin(lu, {
      'skills/lu-kept/SKILL.md': SKILL('lu-kept', 'Lu keeps it'),
      'mcp.json': `${JSON.stringify({ mcpServers: { local: { command: 'echo' } } })}\n`,
    });
    await settled();
    const holders = async () => JSON.stringify(ok(await lu.tool('get_access', { path: `${KB}/${folder}` })));
    expect(await holders()).toContain('Lu Named <lu.kept@example.com>');

    const space = await spaceOf(lu, 'skills');
    await settled();
    expect(space.name).toBe("Lu Named's Skills and Tools");
    expect(await holders()).toContain('Lu Named <lu.kept@example.com>');
    expect(await holders()).not.toContain('lu.kept <lu.kept@example.com>');
    const access = await git('show', `HEAD:${folder}/access.md`);
    expect(access).toContain('Lu Named <lu.kept@example.com>');
    expect(access).not.toContain('lu.kept <');
  }, PG_TEST_TIMEOUT);

  // Was pinned: a refused commit was marked 'failed' and never claimed again. Fixed in 8f6178d1f.
  it('a refused removal commit is committed once commits are allowed again: the space is made, the old folder goes, the tree is clean', async () => {
    const jo = await person('jo@example.com', 'Jo Refused');
    const folder = await oldPlugin(jo, {
      'skills/jo-skill/SKILL.md': SKILL('jo-skill', 'Jo keeps it'),
      'tools/jo.tool': TOOL('jo'),
    });
    const before = await tree(folder);
    // Every commit in the checkout is refused while the hook is there.
    const hooks = resolve(repo, (await git('rev-parse', '--git-path', 'hooks')).trim());
    const hook = join(hooks, 'pre-commit');
    await mkdir(hooks, { recursive: true });
    await writeFile(hook, '#!/bin/sh\necho "refused by the test" >&2\nexit 1\n');
    await chmod(hook, 0o755);
    let space: Space;
    let statusAfter: string;
    try {
      space = await spaceOf(jo, 'skills');
      // The removal is the nodes', at once; git is refused while the hook is there.
      await eventually('the refused commit', async () => (await p.core.db.execute(sql`select count(*)::int as n from change_queue where status = 'failed'`)).rows.length > 0 && ((await p.core.db.execute(sql`select count(*)::int as n from change_queue where status = 'failed'`)).rows[0] as { n: number }).n > 0);
      statusAfter = await status();
    } finally {
      await rm(hook, { force: true });
    }
    console.log(`[personal-folder-move] after a refused commit: git status ${JSON.stringify(statusAfter!)}`);
    // The space has the files at once, and the old folder is no longer listed.
    const inSpace = await filesOf(space!);
    expect(inSpace).toEqual(['skills/jo-skill/SKILL.md', 'tools/jo.tool']);
    for (const file of inSpace) expect(await readIn(jo, space!, file)).toBe(text(before!, file));
    expect((await skillsOf(jo)).filter((s) => s.path === `${folder}/skills/jo-skill`)).toEqual([]);
    // Commits are allowed again: a later change of the branch lands, and so does the removal.
    ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/KnowledgeBase/After.md`, content: '---\nid: after\n---\n# After\n' }));
    await eventually('the later change on the git host', () => run('git', ['cat-file', '-e', 'main:KnowledgeBase/After.md'], { cwd: p.repository }).then(() => true), 90_000);
    await settled();
    await expect(run('git', ['cat-file', '-e', `main:${folder}/skills/jo-skill/SKILL.md`], { cwd: p.repository })).rejects.toBeDefined();
    expect(await status()).toBe('');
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
