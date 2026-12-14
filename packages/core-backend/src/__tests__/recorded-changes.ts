import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileTreeEntry } from '@bevel-software/platform-shared';

/** One write or removal of a change, by workspace path. */
export interface RecordedItem {
  readonly op: 'write' | 'delete';
  readonly path: string;
}

/**
 * One change a feature made to a space's default branch, as the nodes take
 * it: who made it, the message (`null` for a single write, whose commit
 * message the change queue derives) and what it wrote and removed.
 */
export interface RecordedChange {
  readonly author: string | null;
  readonly message: string | null;
  readonly items: RecordedItem[];
}

export interface RecordedChanges {
  readonly changes: RecordedChange[];
  /** Set to make every write or removal at a path containing it refuse, as a refused change does. */
  failUnder: string | null;
}

interface StandIn {
  getWorkspacePath?: (id: string) => Promise<string>;
}

/**
 * A workspace stand-in over one folder per workspace id, given the writes a
 * feature makes on a space's default branch since it no longer commits
 * itself: `writeFile` and `deleteFile` as a person, and `changeTogether` for
 * several as one change. Each lands in the folder (the branch as it is now)
 * and is recorded as the change the nodes would take and the queue commit.
 * Reads of the branch go to the folder: `defaultBranchFiles` is `null`.
 */
export function withRecordedChanges<W extends object>(workspace: W, root: string): { workspace: W; recorded: RecordedChanges } {
  const recorded: RecordedChanges = { changes: [], failUnder: null };
  const ws = workspace as W & StandIn;
  const dirOf = async (id: string) => (ws.getWorkspacePath ? ws.getWorkspacePath(id) : path.join(root, id));
  let open: RecordedChange | null = null;
  const note = (author: { email?: string } | undefined, item: RecordedItem) => {
    if (recorded.failUnder !== null && item.path.includes(recorded.failUnder)) throw new Error('the change was refused');
    if (open) open.items.push(item);
    else recorded.changes.push({ author: author?.email ?? null, message: null, items: [item] });
  };
  const toEntry = async (abs: string, rel: string): Promise<FileTreeEntry | null> => {
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat) return null;
    if (!stat.isDirectory()) return { name: path.basename(rel), relativePath: rel, type: 'file' };
    const children: FileTreeEntry[] = [];
    for (const name of (await fs.readdir(abs)).sort()) {
      const child = await toEntry(path.join(abs, name), `${rel}/${name}`);
      if (child) children.push(child);
    }
    return { name: path.basename(rel), relativePath: rel, type: 'directory', children };
  };
  const extra = {
    readFile: async (id: string, rel: string) => fs.readFile(path.join(await dirOf(id), rel), 'utf-8'),
    writeFile: async (id: string, rel: string, text: string, options?: { failIfExists?: boolean; author?: { email?: string } }) => {
      const abs = path.join(await dirOf(id), rel);
      if (recorded.failUnder !== null && rel.includes(recorded.failUnder)) throw new Error('the change was refused');
      // A write of the text already there is no change, as the nodes say of a file.
      const before = await fs.readFile(abs, 'utf-8').catch(() => null);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      try {
        // Exclusive, as the nodes are: of two creators at once, one is told the file is there.
        await fs.writeFile(abs, text, { flag: options?.failIfExists ? 'wx' : 'w' });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw Object.assign(new Error(`"${rel}" already exists`), { status: 409 });
        throw err;
      }
      if (before !== text) note(options?.author, { op: 'write', path: rel });
    },
    deleteFile: async (id: string, rel: string, author?: { email?: string }) => {
      const abs = path.join(await dirOf(id), rel);
      if (!(await fs.stat(abs).catch(() => null))) throw Object.assign(new Error(`"${rel}" not found`), { status: 404 });
      note(author, { op: 'delete', path: rel });
      await fs.rm(abs, { recursive: true, force: true });
    },
    kindAt: async (id: string, rel: string) => {
      const stat = await fs.stat(path.join(await dirOf(id), rel)).catch(() => null);
      return stat ? (stat.isDirectory() ? 'dir' : 'file') : null;
    },
    listFilesUnder: async (id: string, rel: string) => toEntry(path.join(await dirOf(id), rel), rel),
    defaultBranchFiles: () => null,
    changeTogether: async <T>(_id: string, _wsPath: string, author: { email?: string }, message: string, make: () => Promise<T>): Promise<T> => {
      const change: RecordedChange = { author: author?.email ?? null, message, items: [] };
      open = change;
      try {
        const value = await make();
        if (change.items.length > 0) recorded.changes.push(change);
        return value;
      } finally {
        open = null;
      }
    },
  };
  return { workspace: Object.assign(Object.create(ws) as W, extra), recorded };
}
