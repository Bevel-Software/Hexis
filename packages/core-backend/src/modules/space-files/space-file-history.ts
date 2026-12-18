import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Change } from '@bevel-software/platform-shared';
import type { IGitRunner } from '../../shared/git.contract.js';
import type { INodeVersionStore, NodeRecord } from '../nodes/index.js';
import type { SpaceFiles } from './space-files.js';

/** What a file held from one save to the next, with who made that save and when. */
interface State {
  readonly version: number;
  readonly by: string | null;
  readonly at: Date;
  /** Null for the state the file is in now: its text is the node's. */
  readonly kept: number | null;
}

export interface SpaceFileHistoryDeps {
  files: Pick<SpaceFiles, 'at'>;
  versions: Pick<INodeVersionStore, 'list' | 'get'>;
  /** The name and address of the accounts with these ids. One that is gone is left out. */
  people(ids: readonly string[]): Promise<ReadonlyMap<string, { name: string; email: string }>>;
  git: Pick<IGitRunner, 'run'>;
}

/** The id of a save: its version in seven digits, then zeros, so that it has the form of a commit's. */
const saveIdOf = (version: number): string => String(version).padStart(7, '0').padEnd(40, '0');

/**
 * The history of a file of a space kept in the database, as the history of a
 * file in git is answered: one change per save, newest first, each with what
 * the file held before it and after it.
 *
 * A version row says what the file held until the save that replaced it, and
 * when that was. So the time of a save is the time of the row before it, and
 * the file's first save is when the file was made.
 */
export class SpaceFileHistory {
  constructor(private readonly deps: SpaceFileHistoryDeps) {}

  /** The states of the file, newest first; empty when no file is there. */
  private async states(node: NodeRecord | null): Promise<State[]> {
    // A file the file storage holds has a history too: each state is the address of the file as it was (`SpaceFiles.writeStored`).
    if (!node || (node.content === null && node.storageUrl === null)) return [];
    // The last state of a removed file that came back is the one it has again: it is no save of its own.
    const kept = (await this.deps.versions.list(node.id)).filter((version) => !version.deleted);
    const savedAfter = (n: number): Date => {
      const older = kept[n];
      if (older) return older.savedAt;
      // The oldest one there is. Earlier ones may be past the retention: then its own end is all that is known.
      const oldest = kept[kept.length - 1];
      return !oldest || oldest.version === 1 ? node.createdAt : oldest.savedAt;
    };
    // A save is numbered after the version it replaced: a file that was deleted
    // and came back has a higher version of its own, and that is no save.
    const number = (n: number, own: number): number => (kept[n] ? kept[n].version + 1 : own);
    return [
      { version: number(0, node.version), by: node.updatedBy, at: savedAfter(0), kept: null },
      ...kept.map((version, n) => ({ version: number(n + 1, version.version), by: version.savedBy, at: savedAfter(n + 1), kept: version.version })),
    ];
  }

  async changes(spaceId: string, inside: string, limit: number): Promise<Change[]> {
    const all = await this.states(await this.deps.files.at(spaceId, inside));
    const shown = all.slice(0, limit);
    const people = await this.deps.people([...new Set(shown.flatMap((state) => (state.by === null ? [] : [state.by])))]);
    return shown.map((state) => {
      const who = state.by === null ? undefined : people.get(state.by);
      return {
        sha: saveIdOf(state.version),
        authorName: who?.name ?? 'Unknown',
        authorEmail: who?.email ?? '',
        // Not "the oldest one kept": earlier versions may be past the retention.
        subject: `${state.version === 1 ? 'Add' : 'Update'} ${inside}`,
        committedAt: state.at.toISOString(),
      };
    });
  }

  /** What the file held before and after a save. Null when the file has no such save. */
  async sides(spaceId: string, inside: string, saveId: string): Promise<{ baseline: string | null; current: string | null } | null> {
    const node = await this.deps.files.at(spaceId, inside);
    const states = await this.states(node);
    const n = states.findIndex((state) => saveIdOf(state.version) === saveId);
    if (n < 0) return null;
    const textOf = async (state: State | undefined): Promise<string | null> => {
      if (!state) return null;
      return state.kept === null ? (node!.content ?? node!.storageUrl) : ((await this.deps.versions.get(node!.id, state.kept))?.content ?? null);
    };
    return { baseline: await textOf(states[n + 1]), current: await textOf(states[n]) };
  }

  /** The same as a patch, as `git show` writes one for a file. */
  async patch(spaceId: string, inside: string, saveId: string): Promise<string | null> {
    const sides = await this.sides(spaceId, inside, saveId);
    if (!sides) return null;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-diff-'));
    try {
      for (const [side, text] of [['a', sides.baseline], ['b', sides.current]] as const) {
        const file = path.join(dir, side, inside);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, text ?? '', 'utf-8');
      }
      const { stdout } = await this.deps.git.run(dir, ['diff', '--no-index', '--no-color', '--no-prefix', '--', `a/${inside}`, `b/${inside}`]);
      return stdout;
    } catch (err) {
      // 1 is "they differ", with the patch; anything else is a failure to run it.
      const { exitCode, stdout } = err as { exitCode?: number; stdout?: string };
      if (exitCode === 1) return stdout ?? '';
      throw err;
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
