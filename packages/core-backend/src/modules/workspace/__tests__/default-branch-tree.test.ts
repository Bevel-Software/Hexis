import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { realDisk } from '../../../__tests__/real-disk.js';
import type { TreeWalkOptions } from '../../../shared/fs.contract.js';
import { BevelIgnoreStack } from '../../kb-fs/index.js';
import { DefaultBranchTree, type WalkedSpace } from '../default-branch-tree.js';

/**
 * What a walk of a default branch asks the spaces for: what is in each,
 * once, and the `.bevelignore` files that are there, however many folders a
 * space has. And it sees what listing the folders one by one would.
 */

const REPO = path.resolve('/workspace/kb');

/** A space held in memory that counts what it is asked. */
function space(folder: string, files: Record<string, string>, emptyFolders: string[] = []) {
  const asked = { below: 0, list: 0, text: [] as string[] };
  const nodes = new Map<string, boolean>();
  const addFolders = (inside: string): void => {
    for (let cut = inside.indexOf('/'); cut >= 0; cut = inside.indexOf('/', cut + 1)) nodes.set(inside.slice(0, cut), true);
  };
  // Added last to first: a walk does not depend on the order it is answered in.
  for (const file of Object.keys(files).reverse()) {
    nodes.set(file, false);
    addFolders(file);
  }
  for (const empty of emptyFolders) {
    nodes.set(empty, true);
    addFolders(empty);
  }
  const under = (inside: string) =>
    [...nodes].filter(([at]) => inside === '' || at.startsWith(`${inside}/`)).map(([at, isFolder]) => ({ path: at, folder: isFolder }));
  const held: WalkedSpace = {
    folder,
    kind: async (inside) => (inside === '' ? 'dir' : nodes.has(inside) ? (nodes.get(inside) ? 'dir' : 'file') : null),
    list: async (inside) => {
      asked.list++;
      if (inside !== '' && nodes.get(inside) !== true) return null;
      return under(inside)
        .map((node) => ({ name: node.path.slice(inside === '' ? 0 : inside.length + 1), folder: node.folder }))
        .filter((node) => !node.name.includes('/'));
    },
    below: async (inside) => {
      asked.below++;
      return under(inside);
    },
    text: async (inside) => {
      asked.text.push(inside);
      return files[inside] ?? null;
    },
  };
  return { space: held, asked };
}

async function walked(tree: DefaultBranchTree, root: string, options: TreeWalkOptions = {}): Promise<string[]> {
  const seen: string[] = [];
  await tree.walk(root, options, [
    {
      onDir: (rel, entries) => void seen.push(`${rel}/ ${entries.map((e) => `${e.name}${e.isDirectory() ? '/' : ''}`).join(',')}`),
      onFile: (dir, name) => void seen.push(dir ? `${dir}/${name}` : name),
    },
  ]);
  return seen;
}

const wide = (folders: number): Record<string, string> =>
  Object.fromEntries(Array.from({ length: folders }, (_, i) => [`docs/folder ${i}/sub/page.md`, `page ${i}`]));

describe('DefaultBranchTree walks', () => {
  it.each([3, 200])('ask each space once for what is in it, with %i folders as with any', async (folders) => {
    const notes = space('Notes', { ...wide(folders), '.bevelignore': 'secret/\n', 'secret/x.md': 'x', 'top.md': 't' });
    const plans = space('Teams/Plans', { 'a.md': 'a' });
    const empty = space('Empty', {});
    const tree = new DefaultBranchTree(realDisk(), REPO, [notes.space, plans.space, empty.space]);
    const seen = await walked(tree, REPO, { ignore: true });
    expect(seen).toContain('Empty/ ');
    expect(empty.asked).toEqual({ below: 1, list: 0, text: [] });
    expect(seen).toContain('/ Empty/,Notes/,Teams/');
    expect(seen).toContain('Teams/ Plans/');
    expect(seen).toContain('Teams/Plans/a.md');
    expect(seen.filter((line) => line.endsWith('/page.md'))).toHaveLength(folders);
    expect(seen.some((line) => line.startsWith('Notes/secret'))).toBe(false);
    expect(notes.asked).toEqual({ below: 1, list: 0, text: ['.bevelignore'] });
    expect(plans.asked).toEqual({ below: 1, list: 0, text: [] });
  });

  it('read a `.bevelignore` only where one is, for a caller\'s own rules too', async () => {
    const notes = space('Notes', { ...wide(20), 'docs/folder 3/.bevelignore': 'sub/\n' });
    const tree = new DefaultBranchTree(realDisk(), REPO, [notes.space]);
    const seen = await walked(tree, REPO, { ignore: BevelIgnoreStack.empty((file) => tree.readTextFile(file)) });
    expect(seen.filter((line) => line.endsWith('/page.md'))).toHaveLength(19);
    expect(notes.asked.text).toEqual(['docs/folder 3/.bevelignore']);
  });

  it('see what listing folder by folder shows: the order, an empty folder, a walk from inside a space', async () => {
    const files = { 'b.md': '', 'B/x.md': '', 'a b/c.md': '', 'a-b/d.md': '', 'a.b/e.md': '', 'a/b/c/d.md': '' };
    const tree = new DefaultBranchTree(realDisk(), REPO, [space('Notes', files, ['a/empty']).space]);
    const byHand = async (rel: string): Promise<string[]> => {
      const entries = (await tree.listDir(path.join(REPO, 'Notes', rel)))!;
      const out = [`${rel}/ ${entries.map((e) => `${e.name}${e.isDirectory() ? '/' : ''}`).join(',')}`];
      for (const e of entries) {
        const at = rel ? `${rel}/${e.name}` : e.name;
        out.push(...(e.isDirectory() ? await byHand(at) : [at]));
      }
      return out;
    };
    const all = await walked(tree, path.join(REPO, 'Notes'));
    expect(all).toEqual(await byHand(''));
    expect(all).toContain('a/empty/ ');
    expect(await walked(tree, path.join(REPO, 'Notes', 'a'))).toEqual(expect.arrayContaining(['/ b/,empty/', 'b/c/d.md']));
    expect(await walked(tree, path.join(REPO, 'Notes', 'nowhere'))).toEqual([]);
    expect(await walked(tree, path.join(REPO, 'Elsewhere'))).toEqual([]);
  });
});
