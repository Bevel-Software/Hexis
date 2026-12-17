import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { workspaceIdForBranch } from '../../shared/workspace-id.js';
import { KB, startPersonalPlatform, type Answer, type Person, type PersonalPlatform } from './personal-platform.js';

/**
 * Every file is in a space. A tool path whose first part names no space is
 * refused, on every branch; the root lists the spaces and nothing else; a
 * search of the root is a search of every space the caller may read.
 */

const run = promisify(execFile);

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

const names = (res: Answer): string[] => ((res.body.entries as Array<{ name: string }> | undefined) ?? []).map((e) => e.name);

const noSpace = (first: string) => ({
  status: 404,
  body: { kind: 'space-not-found', error: `There is no space named "${first}". A path starts with the name of a space; list the root to see the spaces.` },
});

const HAND_BOOK = 'Hand Book';
const RITA = { email: 'rita@example.com', name: 'Rita Reader' };

describe.skipIf(!PG_ADMIN_URL)('every file is in a space, through the whole server', () => {
  let p: PersonalPlatform;
  let rita: Person;
  let ritasSpace: string;
  let draft: string;
  const committed = async (path: string, ref = 'main'): Promise<string | null> =>
    run('git', ['show', `${ref}:${path}`], { cwd: p.repository }).then(
      (r) => r.stdout,
      () => null,
    );

  beforeAll(async () => {
    p = await startPersonalPlatform({
      seeded: { 'Archive/old.md': '# Old zebra\n', 'Agents/support.md': 'zebra of an agent\n' },
    });
    const made = await p.admin.call('POST', '/spaces', { app: 'knowledge', name: HAND_BOOK });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    await eventually('the space at the root', async () => names(await p.admin.tool('list_files', { branch: 'main', path: KB })).includes(HAND_BOOK));
    for (const [path, content] of [
      [`${HAND_BOOK}/needle.md`, 'zebra in the hand book\n'],
      [`${HAND_BOOK}/secret.md`, 'zebra kept secret\n'],
      ['KnowledgeBase/needle.md', 'zebra in the knowledge base\n'],
    ]) {
      ok(await p.admin.tool('write_file', { branch: 'main', path: `${KB}/${path}`, content }));
    }
    rita = await p.person(RITA.email, RITA.name);
    const grant = async (path: string, action: string) =>
      eventually(`${action} read on ${path}`, async () => {
        const got = await p.admin.tool('set_access', { path: `${KB}/${path}`, action, verb: 'read', principal: `${RITA.name} <${RITA.email}>` });
        return got.status === 200 ? got : null;
      });
    await grant(HAND_BOOK, 'grant');
    await grant(`${HAND_BOOK}/secret.md`, 'deny');
    const own = await rita.call('POST', '/spaces/personal', { app: 'knowledge' });
    expect(own.status, JSON.stringify(own.body)).toBeLessThan(300);
    ritasSpace = (own.body.space as { name: string }).name;
    ok(await rita.tool('write_file', { branch: 'main', path: `${KB}/${ritasSpace}/mine.md`, content: 'zebra of my own\n' }));
    const branch = await p.admin.tool('create_branch', { branch: 'main', name: 'admin/every-file', space: 'KnowledgeBase' });
    draft = (ok(branch).branch as { name: string }).name;
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  describe('a path in no space is refused by every file tool', () => {
    const calls = (branch: string): Array<[string, Record<string, unknown>, string]> => [
      ['read_file', { branch, path: `${KB}/roles.yaml` }, 'roles.yaml'],
      ['read_file', { branch, path: `${KB}/Archive/old.md` }, 'Archive'],
      ['file_stat', { branch, path: `${KB}/Agents/support.md` }, 'Agents'],
      ['list_files', { branch, path: `${KB}/Archive` }, 'Archive'],
      ['grep', { branch, pattern: 'zebra', path: `${KB}/Archive` }, 'Archive'],
      ['write_file', { branch, path: `${KB}/Archive/new.md`, content: 'x\n' }, 'Archive'],
      ['write_file', { branch, path: `${KB}/new-at-root.md`, content: 'x\n' }, 'new-at-root.md'],
      ['write_files', { branch, files: [{ path: `${KB}/Archive/a.md`, content: 'a\n' }] }, 'Archive'],
      ['write_files', { branch, files: [{ path: `${KB}/KnowledgeBase/a.md`, content: 'a\n' }, { path: `${KB}/Archive/b.md`, content: 'b\n' }] }, 'Archive'],
      ['edit_file', { branch, path: `${KB}/roles.yaml`, old_string: 'Admin', new_string: 'Boss' }, 'roles.yaml'],
      ['delete_file', { branch, path: `${KB}/Archive/old.md` }, 'Archive'],
      ['delete_folder', { branch, path: `${KB}/Archive` }, 'Archive'],
      ['mkdir', { branch, path: `${KB}/Elsewhere` }, 'Elsewhere'],
      ['move_file', { branch, src: `${KB}/Archive/old.md`, dest: `${KB}/KnowledgeBase/old.md` }, 'Archive'],
      ['move_file', { branch, src: `${KB}/KnowledgeBase/needle.md`, dest: `${KB}/Archive/needle.md` }, 'Archive'],
      ['copy_file', { branch, src: `${KB}/Agents/support.md`, dest: `${KB}/KnowledgeBase/support.md` }, 'Agents'],
      ['copy_file', { branch, src: `${KB}/KnowledgeBase/needle.md`, dest: `${KB}/Agents/needle.md` }, 'Agents'],
      ['unzip', { branch, path: `${KB}/Archive/bundle.zip` }, 'Archive'],
      ['unzip', { branch, path: `${KB}/KnowledgeBase/bundle.zip`, destination: `${KB}/Archive` }, 'Archive'],
    ];

    for (const [label, branch] of [
      ['on the default branch', () => 'main'],
      ['on a draft', () => draft],
    ] as const) {
      it(label, async () => {
        for (const [tool, args, first] of calls(branch())) {
          const res = await p.admin.tool(tool, args);
          expect(JSON.stringify({ tool, args, status: res.status, body: res.body })).toBe(JSON.stringify({ tool, args, ...noSpace(first) }));
        }
        // Nothing of it reached the repository.
        expect(await committed('Archive/old.md')).toBe('# Old zebra\n');
        expect(await committed('Agents/support.md')).toBe('zebra of an agent\n');
        expect(await committed('Archive/new.md')).toBeNull();
        expect(await committed('new-at-root.md')).toBeNull();
        expect(await committed('KnowledgeBase/a.md')).toBeNull();
        expect(await committed('Elsewhere/.gitkeep')).toBeNull();
      }, PG_TEST_TIMEOUT);
    }

    it('an upload into a place in no space', async () => {
      const issued = ok(await p.admin.tool('request_file_upload', {}));
      const sent = await fetch(`${String(issued.uploadUrl)}?filename=up.txt`, { method: 'POST', body: new Uint8Array(Buffer.from('uploaded\n')) });
      expect(sent.status).toBeLessThan(300);
      for (const branch of ['main', draft]) {
        expect(await p.admin.tool('apply_file_upload', { branch, token: issued.token, destination: `${KB}/Archive` })).toMatchObject(noSpace('Archive'));
      }
      expect(await committed('Archive/up.txt')).toBeNull();
    }, PG_TEST_TIMEOUT);

    it('a member is refused the same way, whatever they may read', async () => {
      expect(await rita.tool('read_file', { branch: 'main', path: `${KB}/roles.yaml` })).toMatchObject(noSpace('roles.yaml'));
      expect(await rita.tool('write_file', { branch: 'main', path: `${KB}/Archive/x.md`, content: 'x\n' })).toMatchObject(noSpace('Archive'));
    }, PG_TEST_TIMEOUT);

    it('still answers a path in a space, a node address and a staged-file ref', async () => {
      expect(ok(await p.admin.tool('read_file', { branch: 'main', path: `${KB}/KnowledgeBase/needle.md` })).content).toContain('zebra in the knowledge base\n');
      expect(ok(await p.admin.tool('read_file', { branch: 'main', path: `${KB}/${HAND_BOOK}/needle.md` })).content).toContain('zebra in the hand book\n');
      expect(ok(await p.admin.tool('read_file', { branch: draft, path: `${KB}/KnowledgeBase/needle.md` })).content).toContain('zebra in the knowledge base\n');
      expect(names(await p.admin.tool('list_files', { branch: 'main', path: `${KB}/Nodes` }))).toEqual(expect.arrayContaining(['role']));
      // A staged file that is not there is not found as a staged file: never as a path in no space.
      const staged = await p.admin.tool('read_file', { branch: 'main', path: '__tmp__/nothing-staged.txt' });
      expect(staged.status).not.toBe(200);
      expect(staged.body.kind).not.toBe('space-not-found');
    }, PG_TEST_TIMEOUT);
  });

  describe("the app's routes refuse a repository path that no space holds", () => {
    const at = (branch: string, route: string, path: string) =>
      `/workspace/${encodeURIComponent(workspaceIdForBranch(branch))}/${route}?path=${encodeURIComponent(`${KB}/${path}`)}`;
    const OUTSIDE = ['roles.yaml', 'Archive/old.md', 'Agents/support.md', 'access.md'];

    for (const [label, branch] of [
      ['on the default branch', () => p.core.kb.landingBranch],
      ['on a draft', () => `~primary~${draft}`],
    ] as const) {
      it(`reads, raw reads, saves, deletes and makes folders: 404 for a path in no space, ${label}`, async () => {
        for (const path of OUTSIDE) {
          expect((await p.admin.call('GET', at(branch(), 'file', path))).status, path).toBe(404);
          expect((await p.admin.raw('GET', at(branch(), 'file/raw', path))).status, path).toBe(404);
        }
        expect((await p.admin.call('PUT', at(branch(), 'file', 'Archive/route-new.md'), { content: 'x\n' })).status).toBe(404);
        expect((await p.admin.call('PUT', at(branch(), 'file', 'route-root.md'), { content: 'x\n' })).status).toBe(404);
        expect((await p.admin.call('DELETE', at(branch(), 'file', 'Archive/old.md'))).status).toBe(404);
        const folder = await p.admin.call('POST', `/workspace/${encodeURIComponent(workspaceIdForBranch(branch()))}/directory`, { path: `${KB}/RouteElsewhere` });
        expect(folder.status, JSON.stringify(folder.body)).toBe(404);
        // A path in a space is served.
        const inSpace = await p.admin.call('GET', at(branch(), 'file', 'KnowledgeBase/needle.md'));
        expect(inSpace.status, JSON.stringify(inSpace.body)).toBe(200);
        expect(inSpace.body.content).toContain('zebra in the knowledge base');
        // Nothing reached the repository.
        expect(await committed('Archive/old.md')).toBe('# Old zebra\n');
        expect(await committed('Archive/route-new.md')).toBeNull();
        expect(await committed('route-root.md')).toBeNull();
        expect(await committed('RouteElsewhere/.gitkeep')).toBeNull();
      }, PG_TEST_TIMEOUT);
    }

    it("the default branch's tree holds the spaces' folders and no file or folder outside a space", async () => {
      const res = await p.admin.call('GET', `/workspace/${encodeURIComponent(workspaceIdForBranch(p.core.kb.landingBranch))}/files`);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
      const text = JSON.stringify(res.body);
      expect(text).toContain('KnowledgeBase');
      for (const name of ['roles.yaml', 'Archive', 'Agents', 'old.md', 'support.md', '"access.md"', 'mcp-description.md']) {
        expect(text, name).not.toContain(name);
      }
    }, PG_TEST_TIMEOUT);
  });

  describe('the root lists the spaces and nothing else', () => {
    const SPACES = [HAND_BOOK, 'KnowledgeBase', 'Plugins', 'Skills'];

    it('for an admin: every space of every repository by name, then Nodes; not the first repository\'s own files', async () => {
      const root = ok(await p.admin.tool('list_files', { branch: 'main', path: KB }));
      expect(names({ status: 200, body: root })).toEqual([...SPACES, 'Nodes']);
      for (const entry of (root.entries as Array<{ name: string; type: string; canWrite: boolean }>).slice(0, SPACES.length)) {
        expect(entry).toEqual({ name: entry.name, type: 'directory', canWrite: true });
      }
      // Nobody else's personal space.
      expect(names({ status: 200, body: root })).not.toContain(ritasSpace);
    }, PG_TEST_TIMEOUT);

    it('for a member who may read one space of two, with her own personal space after it', async () => {
      const root = ok(await rita.tool('list_files', { branch: 'main', path: KB }));
      const listed = names({ status: 200, body: root }).filter((name) => name !== 'Nodes');
      expect(listed).toEqual([HAND_BOOK, ritasSpace]);
      const entries = root.entries as Array<{ name: string; type: string; canWrite: boolean }>;
      expect(entries.find((e) => e.name === HAND_BOOK)).toEqual({ name: HAND_BOOK, type: 'directory', canWrite: false });
      expect(entries.find((e) => e.name === ritasSpace)).toMatchObject({ name: ritasSpace, type: 'directory', canWrite: true });
      // Nodes, when listed, comes last.
      if (names({ status: 200, body: root }).includes('Nodes')) expect(names({ status: 200, body: root }).at(-1)).toBe('Nodes');
    }, PG_TEST_TIMEOUT);

    it('the same on a draft of the first repository, and on a branch of the other repository', async () => {
      expect(names(await p.admin.tool('list_files', { branch: draft, path: KB }))).toEqual([...SPACES, 'Nodes']);
      const ofHandBook = await p.admin.tool('create_branch', { branch: 'main', name: 'admin/hand-book-edit', space: HAND_BOOK });
      const name = (ok(ofHandBook).branch as { name: string }).name;
      expect(names(await p.admin.tool('list_files', { branch: name, path: KB }))).toEqual([...SPACES, 'Nodes']);
      expect(names(await p.admin.tool('list_files', { branch: `~hand-book~${name}`, path: KB }))).toEqual([...SPACES, 'Nodes']);
      expect(names(await rita.tool('list_files', { branch: draft, path: KB })).filter((n) => n !== 'Nodes')).toEqual([HAND_BOOK, ritasSpace]);
    }, PG_TEST_TIMEOUT);
  });

  describe('grep with no path searches every space the caller may read', () => {
    const paths = (res: Answer) => (res.body.matches as Array<{ path: string }>).map((m) => m.path);

    it('for an admin: in the order of the spaces\' names, across both repositories, never a file in no space or another\'s personal space', async () => {
      for (const path of [undefined, '', KB, `/${KB}`]) {
        const res = await p.admin.tool('grep', { branch: 'main', pattern: 'zebra', ...(path === undefined ? {} : { path }) });
        expect(ok(res).truncated, String(path)).toBe(false);
        const found = paths(res);
        expect(found.slice(0, 2).sort(), String(path)).toEqual([`${KB}/${HAND_BOOK}/needle.md`, `${KB}/${HAND_BOOK}/secret.md`]);
        expect(found.slice(2), String(path)).toEqual([`${KB}/KnowledgeBase/needle.md`]);
      }
    }, PG_TEST_TIMEOUT);

    it('max_results caps the whole answer, and truncated says more is left', async () => {
      const one = ok(await p.admin.tool('grep', { branch: 'main', pattern: 'zebra', max_results: 1 }));
      expect(one).toMatchObject({ truncated: true });
      expect((one.matches as unknown[]).length).toBe(1);
      const two = ok(await p.admin.tool('grep', { branch: 'main', pattern: 'zebra', max_results: 2 }));
      expect(two.truncated).toBe(true);
      expect((two.matches as Array<{ path: string }>).every((m) => m.path.startsWith(`${KB}/${HAND_BOOK}/`))).toBe(true);
      // Exactly as many as there are: nothing is left.
      const three = ok(await p.admin.tool('grep', { branch: 'main', pattern: 'zebra', max_results: 3 }));
      expect(three.truncated).toBe(false);
      expect((three.matches as unknown[]).length).toBe(3);
    }, PG_TEST_TIMEOUT);

    it('for a member: not a space she may not read at its top, not a file she may not read inside one she may, and her own personal space', async () => {
      const res = await rita.tool('grep', { branch: 'main', pattern: 'zebra' });
      expect(ok(res).truncated).toBe(false);
      expect(paths(res)).toEqual([`${KB}/${HAND_BOOK}/needle.md`, `${KB}/${ritasSpace}/mine.md`]);
    }, PG_TEST_TIMEOUT);

    // Since e65f0045b the root search on a draft searches the draft's repository as the draft holds it.
    it('on a draft: the spaces of its repository as the draft holds them, the other repository\'s as its default branch does; the draft\'s change is found with or without its space', async () => {
      ok(await p.admin.tool('write_file', { branch: draft, path: `${KB}/KnowledgeBase/draft-only.md`, content: 'zebra of the draft\n' }));
      const root = await p.admin.tool('grep', { branch: draft, pattern: 'zebra' });
      expect(paths(root).filter((f) => f === `${KB}/KnowledgeBase/draft-only.md`)).toHaveLength(1);
      expect(paths(root)).toContain(`${KB}/${HAND_BOOK}/needle.md`);
      expect(paths(root)).toContain(`${KB}/KnowledgeBase/needle.md`);
      const named = await p.admin.tool('grep', { branch: draft, pattern: 'zebra', path: `${KB}/KnowledgeBase` });
      expect(paths(named)).toContain(`${KB}/KnowledgeBase/draft-only.md`);
    }, PG_TEST_TIMEOUT);
  });
});

describe.skipIf(!PG_ADMIN_URL)('a deployment with no space', () => {
  let p: PersonalPlatform;
  beforeAll(async () => {
    p = await startPersonalPlatform({ existing: false });
  }, PG_TEST_TIMEOUT);
  afterAll(async () => {
    await p?.stop();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('lists no space at the root, finds nothing at the root, and refuses the repository\'s own files', async () => {
    const spaces = ok(await p.admin.call('GET', '/spaces')).spaces as Array<{ name: string; kind: string }>;
    const inRepositories = spaces.filter((s) => s.kind !== 'personal').map((s) => s.name);
    const root = names(await p.admin.tool('list_files', { branch: 'main', path: KB }));
    expect(root.filter((n) => n !== 'Nodes')).toEqual(inRepositories.sort((a, b) => a.localeCompare(b)));
    expect(root).not.toContain('access.md');
    expect(root).not.toContain('roles.yaml');
    expect(await p.admin.tool('read_file', { branch: 'main', path: `${KB}/access.md` })).toMatchObject(noSpace('access.md'));
    if (inRepositories.length === 0) {
      expect(ok(await p.admin.tool('grep', { branch: 'main', pattern: 'access' }))).toEqual({ matches: [], truncated: false });
    }
  }, PG_TEST_TIMEOUT);
});
