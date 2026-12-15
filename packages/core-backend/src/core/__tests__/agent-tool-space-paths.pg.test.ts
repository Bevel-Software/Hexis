import AdmZip from 'adm-zip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, eventually, startSpacePathsPlatform, type Answer, type SpacePathsPlatform } from './agent-tool-space-paths-platform.js';

/**
 * Space paths at the agent tools, through the whole server (commits
 * f2226ec21 and 38fbb49f7).
 *
 * Two kinds of space: `Sales`, kept in a repository of its own (its files sit
 * at that repository's root), and `KnowledgeBase`, a folder of the first,
 * shared repository. An agent names a file of either by its space path
 * (`knowledge-base/Sales/Pricing.md`); every answer and every refusal names
 * it the same way. For `KnowledgeBase` the space path and the repository path
 * are the same text, so nothing there may change.
 *
 * Each space gets a draft: `admin/sales-edit` (in the `sales` repository) and
 * `admin/kb-edit` (in the first one). A second person, Zed, may write the
 * folder `Team` of each space but is denied write on `Team/Locked.md`.
 */

const ZED = 'zed@example.com';
const PAGE = (id: string, title: string) => `---\nid: ${id}\n---\n# ${title}\n`;

interface Kind {
  /** The space's name. */
  space: 'Sales' | 'KnowledgeBase';
  /** Its own repository, or a folder of the shared one. */
  how: string;
  /** The draft of the space. */
  draft: string;
}
const OWN: Kind = { space: 'Sales', how: 'a space with its own repository', draft: 'admin/sales-edit' };
const SHARED: Kind = { space: 'KnowledgeBase', how: 'a space that is a folder of a shared repository', draft: 'admin/kb-edit' };
const KINDS = [OWN, SHARED];

/** The space path of `rest` in the space `k`, as an agent passes it. */
const at = (k: Kind, rest = '') => (rest === '' ? `${KB}/${k.space}` : `${KB}/${k.space}/${rest}`);

/** Every path-like string in `value`: a value under a key a tool answers paths under. */
function pathsIn(value: unknown, keys = new Set(['path', 'paths', 'files', 'src', 'dest', 'changedPaths', 'uncommittedPaths'])): string[] {
  const out: string[] = [];
  const walk = (node: unknown, key: string | null) => {
    if (typeof node === 'string') {
      if (key !== null && keys.has(key)) out.push(node);
    } else if (Array.isArray(node)) node.forEach((item) => walk(item, key));
    else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) walk(v, k);
  };
  walk(value, null);
  return out;
}

const said = (res: Answer) => JSON.stringify(res.body);

let p: SpacePathsPlatform;
let zed = '';
let personal = '';

beforeAll(async () => {
  if (!PG_ADMIN_URL) return;
  p = await startSpacePathsPlatform();
  const made = await p.call('POST', '/spaces', { app: 'knowledge', name: 'Sales' });
  expect(made.status, said(made)).toBe(201);
  expect(made.body.space).toMatchObject({ repositoryKey: 'sales', folder: '' });
  await eventually('Sales at the root', async () =>
    ((await p.tool('list_files', { branch: 'main', path: KB })).body.entries as Array<{ name: string }> | undefined)?.some((e) => e.name === 'Sales'),
  );
  const mine = await p.call('POST', '/spaces/personal', { app: 'knowledge' });
  expect(mine.status, said(mine)).toBeLessThan(300);
  personal = (mine.body.space as { name: string }).name;
  zed = await p.person(ZED, 'Zed');

  for (const k of KINDS) {
    const id = k.space.toLowerCase();
    for (const [rest, text] of [
      ['Pricing.md', PAGE(`pricing-${id}`, 'Pricing')],
      ['Deals/Acme.md', PAGE(`acme-${id}`, 'Acme')],
      ['Team/Plan.md', PAGE(`plan-${id}`, 'Plan')],
      ['Team/Locked.md', PAGE(`locked-${id}`, 'Locked')],
    ] as const) {
      await p.ok('write_file', { branch: 'main', path: at(k, rest), content: text });
    }
    await p.ok('set_access', { path: at(k, 'Team'), action: 'grant', verb: 'read', principal: `Zed <${ZED}>` });
    await p.ok('set_access', { path: at(k, 'Team'), action: 'grant', verb: 'write', principal: `Zed <${ZED}>` });
    await p.ok('set_access', { path: at(k, 'Team/Locked.md'), action: 'deny', verb: 'write', principal: `Zed <${ZED}>` });
    // The admin's own download right: the seeded KnowledgeBase grants none.
    await p.ok('set_access', { path: at(k, 'Deals'), action: 'grant', verb: 'download', principal: 'admin <admin@example.com>' });
    await p.ok('set_access', { path: at(k, 'Pricing.md'), action: 'grant', verb: 'download', principal: 'admin <admin@example.com>' });
  }
  await p.settled();
  for (const k of KINDS) {
    const created = await p.ok('create_branch', { branch: 'main', name: k.draft, space: k.space });
    expect((created.branch as { name: string }).name).toBe(k.draft);
    await p.ok('write_file', { branch: k.draft, path: at(k, 'Pricing.md'), content: PAGE(`pricing-${k.space.toLowerCase()}`, 'Pricing v2'), mode: 'overwrite' });
  }
}, PG_TEST_TIMEOUT * 3);

afterAll(async () => {
  await p?.stop();
  await dropScratchDatabases();
}, PG_TEST_TIMEOUT);

describe.skipIf(!PG_ADMIN_URL)('1. compare_file takes plain branch names, in the repository of the workspace', () => {
  for (const k of KINDS) {
    it(`compares main with the draft by their plain names, in ${k.how}`, async () => {
      for (const [branch, from, to] of [
        [k.draft, 'main', k.draft],
        [k.draft, k.draft, 'main'],
        ['main', 'main', k.draft],
        ['main', k.draft, 'main'],
      ] as const) {
        const res = await p.tool('compare_file', { branch, path: at(k, 'Pricing.md'), from, to });
        expect(res.status, `${branch} ${from}..${to}: ${said(res)}`).toBe(200);
        expect(res.body.path).toBe(`${k.space}/Pricing.md`);
        const [minus, plus] = from === 'main' ? ['-# Pricing\n', '+# Pricing v2'] : ['-# Pricing v2', '+# Pricing\n'];
        expect(res.body.diff).toContain(minus);
        expect(res.body.diff).toContain(plus);
      }
    });
  }

  it('still takes the qualified form ~key~branch, in a space with its own repository', async () => {
    const res = await p.tool('compare_file', { branch: OWN.draft, path: at(OWN, 'Pricing.md'), from: '~sales~main', to: `~sales~${OWN.draft}` });
    expect(res.status, said(res)).toBe(200);
    expect(res.body.diff).toContain('+# Pricing v2');
  });

  it('still takes the qualified form ~key~branch, in a space of the shared repository', async () => {
    const res = await p.tool('compare_file', { branch: SHARED.draft, path: at(SHARED, 'Pricing.md'), from: '~primary~main', to: `~primary~${SHARED.draft}` });
    expect(res.status, said(res)).toBe(200);
    expect(res.body.diff).toContain('+# Pricing v2');
  });
});

describe.skipIf(!PG_ADMIN_URL)('2. request_file_download works for files of any space, answered by space paths', () => {
  for (const k of KINDS) {
    it(`answers files, folders, their files and refusals by space paths, in ${k.how}`, async () => {
      for (const branch of ['main', k.draft]) {
        const res = await p.tool('request_file_download', { branch, paths: [at(k, 'Pricing.md'), at(k, 'Deals'), at(k, 'Nope.md')] });
        expect(res.status, said(res)).toBe(200);
        const files = res.body.files as Array<{ path: string; downloadUrl: string }>;
        const folders = res.body.folders as Array<{ path: string; files: string[]; downloadUrl: string }>;
        const refused = res.body.refused as Array<{ path: string; reason: string }>;
        expect(files.map((f) => f.path).sort(), said(res)).toEqual([at(k, 'Deals/Acme.md'), at(k, 'Pricing.md')]);
        expect(folders.map((f) => [f.path, f.files])).toEqual([[at(k, 'Deals'), [at(k, 'Deals/Acme.md')]]]);
        expect(refused).toEqual([{ path: at(k, 'Nope.md'), reason: 'not found' }]);
        // A link gives the bytes of the file it was answered for.
        const one = files.find((f) => f.path === at(k, 'Pricing.md'))!;
        const got = await fetch(one.downloadUrl, { headers: {} });
        expect(got.status).toBe(200);
        expect(await got.text()).toContain(branch === 'main' ? '# Pricing\n' : '# Pricing v2');
      }
    });
  }

  it('builds one download per repository in one call, and refuses a path in no space and one in a personal space', async () => {
    const res = await p.tool('request_file_download', {
      branch: 'main',
      paths: [at(OWN, 'Pricing.md'), at(SHARED, 'Pricing.md'), `${KB}/Nowhere/x.md`, `${KB}/${personal}/Notes.md`],
    });
    expect(res.status, said(res)).toBe(200);
    expect((res.body.files as Array<{ path: string }>).map((f) => f.path).sort()).toEqual([at(SHARED, 'Pricing.md'), at(OWN, 'Pricing.md')].sort());
    const refused = res.body.refused as Array<{ path: string; reason: string }>;
    expect(refused.map((r) => r.path).sort()).toEqual([`${KB}/${personal}/Notes.md`, `${KB}/Nowhere/x.md`].sort());
    for (const r of refused) expect(r.reason.length, JSON.stringify(r)).toBeGreaterThan(0);
    expect(refused.find((r) => r.path.includes(personal))!.reason).toMatch(/personal space/);
  });

  const zipped = async (k: Kind): Promise<string[]> => {
    const res = await p.tool('request_file_download', { branch: 'main', paths: [at(k, 'Deals')] });
    const folder = (res.body.folders as Array<{ downloadUrl: string }>)[0]!;
    const zip = new AdmZip(Buffer.from(await (await fetch(folder.downloadUrl)).arrayBuffer()));
    return zip.getEntries().map((e) => e.entryName).filter((n) => !n.endsWith('/'));
  };

  it('a folder zip of a space of the shared repository holds the space path of each file', async () => {
    expect(await zipped(SHARED)).toEqual(['KnowledgeBase/Deals/Acme.md']);
  });

  // Was pinned: for a space with its own repository the zip's entry was
  // `Deals/Acme.md`, which put back at `knowledge-base/` names a space `Deals`,
  // not `Sales`. Fixed in 4c15a73d9: the zip names its files from the space.
  it('a folder zip of a space with its own repository holds the space path of each file', async () => {
    expect(await zipped(OWN)).toEqual(['Sales/Deals/Acme.md']);
  });
});

describe.skipIf(!PG_ADMIN_URL)('3. a refusal names each path as the caller passed it', () => {
  for (const k of KINDS) {
    it(`write_file mode create on an existing file, on the draft, in ${k.how}`, async () => {
      const res = await p.tool('write_file', { branch: k.draft, path: at(k, 'Pricing.md'), content: 'x', mode: 'create' });
      expect(res.status, said(res)).toBe(409);
      expect(res.body.error).toBe(`"${at(k, 'Pricing.md')}" already exists — pass mode: overwrite to replace it, or write to a different path.`);
      expect(res.body.path).toBe(at(k, 'Pricing.md'));
    });

    it(`write_file mode update on a missing file, on the draft, in ${k.how}`, async () => {
      const res = await p.tool('write_file', { branch: k.draft, path: at(k, 'Missing.md'), content: 'x', mode: 'update' });
      expect(res.status, said(res)).toBe(404);
      expect(res.body.error).toBe(`"${at(k, 'Missing.md')}" does not exist — pass mode: create to create it.`);
      expect(res.body.path).toBe(at(k, 'Missing.md'));
    });

    it(`delete_folder refused for a child the caller may not write, naming the child, in ${k.how}`, async () => {
      // On the protected default branch, where a denied write is refused.
      const res = await p.tool('delete_folder', { branch: 'main', path: at(k, 'Team'), confirm: true }, zed);
      expect(res.status, said(res)).toBe(403);
      expect(res.body.error).toBe(`You don't have permission to write "${at(k, 'Team/Locked.md')}", which is in "${at(k, 'Team')}".`);
    });

    it(`move_file to a taken destination in a folder, on the draft, in ${k.how}`, async () => {
      // A source with no access rules of its own: one with rules is not moved in a draft.
      const src = at(k, `Free-${k.space}.md`);
      await p.ok('write_file', { branch: k.draft, path: src, content: PAGE(`free-${k.space.toLowerCase()}`, 'Free') });
      const res = await p.tool('move_file', { branch: k.draft, src, dest: at(k, 'Deals/Acme.md') });
      expect(res.status, said(res)).toBe(409);
      // The sentence names the file and its folder, the same for either kind of space.
      expect(res.body.error).toBe('A file named Acme.md already exists in Deals.');
    });

    it(`a history tool refusal (read_file_at, list_file_changes, compare_file) names the space path, on the draft, in ${k.how}`, async () => {
      // Zed may not read Pricing.md.
      for (const [tool, extra] of [
        ['read_file_at', { at: 'main' }],
        ['list_file_changes', {}],
        ['compare_file', { from: k.draft, to: 'main' }],
      ] as const) {
        const res = await p.tool(tool, { branch: k.draft, path: at(k, 'Pricing.md'), ...extra }, zed);
        expect(res.status, `${tool}: ${said(res)}`).toBe(403);
        expect(res.body.kind).toBe('read-denied');
        expect(res.body.path, `${tool}: ${said(res)}`).toBe(`${k.space}/Pricing.md`);
        expect(res.body.error, tool).toBe(`You don't have permission to read "${k.space}/Pricing.md".`);
      }
    });

    it(`write_file refused for a file the caller may not read: the write-denied details name the space path, in ${k.how}`, async () => {
      const res = await p.tool('write_file', { branch: k.draft, path: at(k, 'Pricing.md'), content: 'x', mode: 'overwrite' }, zed);
      expect(res.status, said(res)).toBe(403);
      expect(res.body.kind).toBe('write-denied');
      expect(res.body.path).toBe(at(k, 'Pricing.md'));
      expect(String(res.body.error)).toContain(`"${at(k, 'Pricing.md')}"`);
    });

    it(`set_access revoke of an inherited grant: the refusal's path is the folder's space path, in ${k.how}`, async () => {
      const res = await p.tool('set_access', { path: at(k, 'Team/Plan.md'), action: 'revoke', verb: 'write', principal: `Zed <${ZED}>` });
      expect(res.status, said(res)).toBe(409);
      expect(res.body.kind).toBe('inherited');
      expect(res.body.path).toBe(at(k, 'Team'));
    });
  }


  // ── Each pin beside the same call on a space of the shared repository ──

  /**
   * Run `check` for the shared space and for the own one. Each was a pin for the
   * own one; all pass at 5c0eecd0d but the one still `open`, which stays a pin.
   */
  const pinned = (what: string, check: (k: Kind) => Promise<void>, opts: { open?: boolean } = {}) => {
    it(`${what}, in ${SHARED.how}`, () => check(SHARED));
    if (opts.open) it.fails(`PIN: ${what}, in ${OWN.how}`, () => check(OWN));
    else it(`${what}, in ${OWN.how}`, () => check(OWN));
  };

  pinned('set_access revoke of an inherited grant names the folder above by its space path in its sentence', async (k) => {
    const res = await p.tool('set_access', { path: at(k, 'Team/Plan.md'), action: 'revoke', verb: 'write', principal: `Zed <${ZED}>` });
    expect(res.body.error).toBe(`This access comes from the folder "${at(k, 'Team')}". Revoke it there, or deny it here with the action "deny".`);
  });

  // Still open at 5c0eecd0d for a space with its own repository.
  pinned('move_file to a taken destination at the top of the space names the space as the folder', async (k) => {
    const res = await p.tool('move_file', { branch: k.draft, src: at(k, `Free-${k.space}.md`), dest: at(k, 'Pricing.md') });
    expect(res.status, said(res)).toBe(409);
    expect(res.body.error).toBe(`A file named Pricing.md already exists in ${k.space}.`);
  }, { open: true });

  pinned('move_file of a file with access rules of its own, on a draft, names it by its space path', async (k) => {
    const res = await p.tool('move_file', { branch: k.draft, src: at(k, 'Pricing.md'), dest: at(k, 'Moved.md') });
    expect(res.status, said(res)).toBe(400);
    expect(res.body.error).toBe(
      `"${k.space}/Pricing.md" has access rules of its own, or holds something that has, so it cannot be moved or renamed in a draft; move it on the main branch.`,
    );
  });

  pinned('the write-denied reason names the space path', async (k) => {
    const res = await p.tool('write_file', { branch: k.draft, path: at(k, 'Pricing.md'), content: 'x', mode: 'overwrite' }, zed);
    expect(res.body.reason).toBe(`You don't have read access to "${k.space}/Pricing.md"; only what you can read can be created, changed or removed.`);
  });

  // Answers, not refusals: the sentence an answer carries.
  pinned('write_files names a refused file by its space path in the item\'s message', async (k) => {
    const res = await p.tool('write_files', { branch: k.draft, files: [{ path: at(k, 'Pricing.md'), content: 'x', mode: 'create' }] });
    const item = (res.body.files as Array<{ path: string; message: string }>)[0]!;
    expect(item.path).toBe(at(k, 'Pricing.md'));
    expect(item.message).toBe(`"${at(k, 'Pricing.md')}" already exists — pass mode: overwrite to replace it, or write to a different path.`);
  });

  pinned('delete_folder that waits for confirm names the folder by its space path in its message', async (k) => {
    const res = await p.tool('delete_folder', { branch: k.draft, path: at(k, 'Deals') });
    expect(res.body.confirmationRequired, said(res)).toBe(true);
    expect(res.body.message).toMatch(new RegExp(`^Nothing was deleted: "${at(k, 'Deals')}" holds \\d+ files?, so deleting it requires confirm: true\\.$`));
  });
});

describe.skipIf(!PG_ADMIN_URL)('4. a history tool with a branch and a space but no path answers space paths', () => {
  for (const k of KINDS) {
    it(
      `branch_status names uncommitted and changed paths by space path, in ${k.how}`,
      async () => {
        const page = `Status-${k.space}.md`;
        await p.ok('write_file', { branch: k.draft, path: at(k, page), content: PAGE(`status-${k.space.toLowerCase()}`, 'Status') });
        const now = await p.ok('branch_status', { branch: k.draft, space: k.space });
        const either = [...(now.uncommittedPaths as string[]), ...(now.changedPaths as string[])];
        expect(either, JSON.stringify(now)).toContain(`${k.space}/${page}`);
        // A compare commits what was saved on either side first: the saves become a commit of the draft.
        await p.ok('compare_file', { branch: k.draft, path: at(k, page), from: k.draft, to: 'main' });
        const later = await eventually('the save committed on the draft', async () => {
          const status = await p.ok('branch_status', { branch: k.draft, space: k.space });
          return (status.changedPaths as string[]).includes(`${k.space}/${page}`) ? status : null;
        });
        expect(later.uncommittedPaths).toEqual([]);
        expect(later.changedPaths).toContain(`${k.space}/Pricing.md`);
        for (const path of pathsIn(later)) expect(path.startsWith(`${k.space}/`), path).toBe(true);
      },
      PG_TEST_TIMEOUT,
    );
  }
});
