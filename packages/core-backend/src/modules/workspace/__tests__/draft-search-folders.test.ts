import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DraftSearchFolders } from '../index.js';

/**
 * The folders that hold, per draft, the files it reads differently from the
 * default branch, to be searched: brought to what the draft holds now, a
 * file at a time, and never trusted from an earlier process.
 */

let root: string;
const WS = 'ann%2Fdraft';
const KB = 'knowledge-base';

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'draft-search-folders-'));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** A reader that answers each path with its content id's text, and counts what it was asked for. */
function reader(files: Map<string, string>) {
  const asked: string[] = [];
  return {
    asked,
    read: async (paths: readonly string[]) => {
      asked.push(...paths);
      return paths.map((p) => Buffer.from(`content ${files.get(p)}`));
    },
  };
}

async function listing(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (at: string) => {
    for (const entry of await fs.readdir(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = await fs.readFile(full, 'utf-8');
    }
  };
  await walk(dir);
  return out;
}

describe('DraftSearchFolders', () => {
  it('holds exactly the files named, and writes or removes only what changed since', async () => {
    const folders = new DraftSearchFolders(path.join(root, 'search'));
    const first = new Map([['a.md', '1'], ['Team/b.md', '2'], ['Team/c.md', '3']]);
    const one = reader(first);
    const dir = await folders.sync(WS, KB, first, one.read);
    expect(await listing(dir)).toEqual({ [`${KB}/a.md`]: 'content 1', [`${KB}/Team/b.md`]: 'content 2', [`${KB}/Team/c.md`]: 'content 3' });
    expect(one.asked.sort()).toEqual(['Team/b.md', 'Team/c.md', 'a.md']);

    // b changed, c gone, d new, a as it was: only b and d are read.
    const second = new Map([['a.md', '1'], ['Team/b.md', '2b'], ['d.md', '4']]);
    const two = reader(second);
    expect(await folders.sync(WS, KB, second, two.read)).toBe(dir);
    expect(await listing(dir)).toEqual({ [`${KB}/a.md`]: 'content 1', [`${KB}/Team/b.md`]: 'content 2b', [`${KB}/d.md`]: 'content 4' });
    expect(two.asked.sort()).toEqual(['Team/b.md', 'd.md']);

    // Nothing of the draft's own left: an empty folder, still there to be searched.
    const none = reader(new Map());
    await folders.sync(WS, KB, new Map(), none.read);
    expect(await listing(dir)).toEqual({});
    expect(none.asked).toEqual([]);
  });

  it('puts a file where a folder was and a folder where a file was', async () => {
    const folders = new DraftSearchFolders(path.join(root, 'search'));
    const first = new Map([['Shape', '1'], ['Nest/inner.md', '2']]);
    const dir = await folders.sync(WS, KB, first, reader(first).read);
    const second = new Map([['Shape/deep.md', '3'], ['Nest', '4']]);
    await folders.sync(WS, KB, second, reader(second).read);
    expect(await listing(dir)).toEqual({ [`${KB}/Shape/deep.md`]: 'content 3', [`${KB}/Nest`]: 'content 4' });
  });

  it('keeps its folders apart from every other process: its own from an earlier life and those of processes gone are removed, a running one\'s are left', async () => {
    const base = path.join(root, 'search');
    const at = path.join(base, String(process.pid));
    // Left by an earlier process of this id: a file of this draft, and a draft that no longer exists.
    await fs.mkdir(path.join(at, WS, KB), { recursive: true });
    await fs.writeFile(path.join(at, WS, KB, 'stale.md'), 'from before');
    await fs.mkdir(path.join(at, 'gone', KB), { recursive: true });
    await fs.writeFile(path.join(at, 'gone', KB, 'x.md'), 'from before');
    // Another server-worker that is running (this test's parent), one that is gone, and something that is no process's.
    const gonePid = 2 ** 22 + 12345;
    for (const name of [String(process.ppid), String(gonePid), 'not-a-process']) {
      await fs.mkdir(path.join(base, name, WS), { recursive: true });
    }

    const folders = new DraftSearchFolders(base);
    const mine = new Map([['a.md', '1']]);
    const dir = await folders.sync(WS, KB, mine, reader(mine).read);
    expect(await listing(dir)).toEqual({ [`${KB}/a.md`]: 'content 1' });
    expect(await fs.readdir(at)).toEqual([WS]);
    expect((await fs.readdir(base)).sort()).toEqual([String(process.pid), String(process.ppid)].sort());

    const other = new Map([['a.md', '9']]);
    const otherDir = await folders.sync('bob%2Fdraft', KB, other, reader(other).read);
    expect(otherDir).not.toBe(dir);
    expect(await listing(dir)).toEqual({ [`${KB}/a.md`]: 'content 1' });
    // Either spelling of a draft's id is the one draft.
    expect(await folders.sync('ann/draft', KB, mine, reader(mine).read)).toBe(dir);

    await folders.remove(WS);
    expect((await fs.readdir(at)).sort()).toEqual(['bob%2Fdraft']);
    // Searched again after that: made again, from nothing.
    const again = reader(mine);
    await folders.sync(WS, KB, mine, again.read);
    expect(again.asked).toEqual(['a.md']);
  });

  it('makes one change to a draft at a time, and a change that failed does not stop the next', async () => {
    const folders = new DraftSearchFolders(path.join(root, 'search'));
    const files = new Map([['a.md', '1']]);
    const failing = folders.sync(WS, KB, files, async () => {
      throw new Error('the repository could not be read');
    });
    const next = folders.sync(WS, KB, files, reader(files).read);
    await expect(failing).rejects.toThrow('could not be read');
    expect(await listing(await next)).toEqual({ [`${KB}/a.md`]: 'content 1' });
  });
});
