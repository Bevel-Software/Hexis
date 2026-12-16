import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases } from '../../__tests__/pg-scratch.js';
import { KB, eventually, startSpacePathsPlatform, type SpacePathsPlatform } from './agent-tool-space-paths-platform.js';

/**
 * D31 through the whole server: `move_file` on a draft and on the default
 * branch write the SAME link text, the space form for a root link
 * (`/knowledge-base/<Space>/…`). Two spaces: `Sales`, a repository of its own,
 * and `Wiki`, the shared repository's folder `KnowledgeBase` renamed, so its
 * name differs from its folder. `Eng` is another repository whose root links
 * must be left alone.
 */

interface Kind { space: string; folder: string; draft: string; how: string }
const OWN: Kind = { space: 'Sales', folder: '', draft: 'admin/sales-links', how: 'a space with its own repository' };
const SHARED: Kind = { space: 'Wiki', folder: 'KnowledgeBase', draft: 'admin/wiki-links', how: 'a folder space whose name differs from its folder' };
const KINDS = [OWN, SHARED];
const at = (k: Kind, rest: string) => `${KB}/${k.space}/${rest}`;
/** The root link to `rest` in the repository form (the path from the repository's root). */
const repoForm = (k: Kind, rest: string) => `/${KB}/${k.folder ? `${k.folder}/` : ''}${rest}`;

const page = (k: Kind) =>
  [
    `---\nid: index-${k.space.toLowerCase()}\n---\n# Index`,
    `[space](/${KB}/${k.space}/Old/Plan.md#goal)`,
    `[repo](${repoForm(k, 'Old/Plan.md')})`,
    '[rel](../Old/Plan.md)',
    `[bare](${KB}/${k.space}/Old/Plan.md)`,
    `[other](/${KB}/Eng/Old/Plan.md)`,
    `[untouched](/${KB}/${k.space}/Keep.md)`,
    '',
  ].join('\n');

let p: SpacePathsPlatform;
const after: Record<string, { draft: string; main: string }> = {};

async function readOn(branch: string, path: string): Promise<string> {
  return (await p.ok('read_file', { branch, path })).content as string;
}

beforeAll(async () => {
  if (!PG_ADMIN_URL) return;
  p = await startSpacePathsPlatform();
  for (const name of ['Sales', 'Eng']) {
    const made = await p.call('POST', '/spaces', { app: 'knowledge', name });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  }
  const listed = await p.call('GET', '/spaces');
  const kb = (listed.body.spaces as Array<{ id: string; name: string }>).find((s) => s.name === 'KnowledgeBase');
  expect(kb, JSON.stringify(listed.body).slice(0, 400)).toBeTruthy();
  const renamed = await p.call('PATCH', `/spaces/${kb!.id}`, { name: 'Wiki' });
  expect(renamed.status, JSON.stringify(renamed.body)).toBeLessThan(300);
  await eventually('the three spaces at the root', async () => {
    const names = ((await p.tool('list_files', { branch: 'main', path: KB })).body.entries as Array<{ name: string }> | undefined)?.map((e) => e.name) ?? [];
    return ['Sales', 'Eng', 'Wiki'].every((n) => names.includes(n));
  });
  await p.ok('write_file', { branch: 'main', path: `${KB}/Eng/Old/Plan.md`, content: '# Eng plan\n' });
  for (const k of KINDS) {
    await p.ok('write_file', { branch: 'main', path: at(k, 'Old/Plan.md'), content: `---\nid: plan-${k.space.toLowerCase()}\n---\n# Plan\n` });
    await p.ok('write_file', { branch: 'main', path: at(k, 'Keep.md'), content: '# Keep\n' });
    await p.ok('write_file', { branch: 'main', path: at(k, 'Pages/Index.md'), content: page(k) });
  }
  await p.settled();
  for (const k of KINDS) {
    await p.ok('create_branch', { branch: 'main', name: k.draft, space: k.space });
    // The same move, once on the draft and once on the default branch.
    await p.ok('move_file', { branch: k.draft, src: at(k, 'Old'), dest: at(k, 'New') });
    await p.ok('move_file', { branch: 'main', src: at(k, 'Old'), dest: at(k, 'New') });
    after[k.space] = { draft: await readOn(k.draft, at(k, 'Pages/Index.md')), main: await readOn('main', at(k, 'Pages/Index.md')) };
  }
}, PG_TEST_TIMEOUT * 3);

afterAll(async () => {
  await p?.stop();
  await dropScratchDatabases();
}, PG_TEST_TIMEOUT);

describe.skipIf(!PG_ADMIN_URL)('move_file writes root links by their space, on a draft and on the default branch (D31)', () => {
  for (const k of KINDS) {
    it(`${k.how}: on the default branch, the space-form root link is rewritten in the space form`, () => {
      expect(after[k.space].main).toContain(`[space](/${KB}/${k.space}/New/Plan.md#goal)`);
      expect(after[k.space].main).toContain('[rel](../New/Plan.md)');
    });

    // B1: a root link in the repository form is followed on the default
    // branch as on the draft (becfa1dfb), in a space of its own repository.
    // PIN B1, a folder space renamed (`KnowledgeBase` → `Wiki`): still open
    // after becfa1dfb. move_file on main leaves
    // `[repo](/knowledge-base/KnowledgeBase/Old/Plan.md)` as it was, where the
    // draft writes `[repo](/knowledge-base/Wiki/New/Plan.md)`. The link's first
    // part is the space's FORMER name, so `spaces.resolve` finds a space
    // (viaFormerName) and the move's `rooted.read` returns the path untouched
    // (`database-space-tools.ts`, `planLinksOf`): it never matches the moved folder.
    (k === SHARED ? it.fails : it)(`B1 ${k.how}: the draft and the default branch write the same text`, () => {
      expect(after[k.space].draft).toBe(after[k.space].main);
    });

    it(`${k.how}: space-form and repository-form root links come out in the space form, on the draft`, () => {
      const text = after[k.space].draft;
      expect(text).toContain(`[space](/${KB}/${k.space}/New/Plan.md#goal)`);
      expect(text).toContain(`[repo](/${KB}/${k.space}/New/Plan.md)`);
      expect(text).toContain('[rel](../New/Plan.md)');
      expect(text).toContain(`[untouched](/${KB}/${k.space}/Keep.md)`);
    });

    it(`${k.how}: a root link into a space of another repository is left alone`, () => {
      expect(after[k.space].draft).toContain(`[other](/${KB}/Eng/Old/Plan.md)`);
      expect(after[k.space].main).toContain(`[other](/${KB}/Eng/Old/Plan.md)`);
    });
  }

  // Was pin P1. Accepted (lead): a bare `knowledge-base/<Space>/…` link (no leading
  // slash) is an ordinary relative link (82cddc33d). From `Pages/Index.md` it names
  // `Pages/knowledge-base/<Space>/Old/Plan.md`, not the moved file, so a move leaves it as written.
  for (const k of KINDS) {
    it(`P1 ${k.how}: a bare kb-folder link is relative, and the move leaves it as written, on the draft and the default branch`, () => {
      expect(after[k.space].draft).toContain(`[bare](${KB}/${k.space}/Old/Plan.md)`);
      expect(after[k.space].main).toContain(`[bare](${KB}/${k.space}/Old/Plan.md)`);
    });
  }
});
