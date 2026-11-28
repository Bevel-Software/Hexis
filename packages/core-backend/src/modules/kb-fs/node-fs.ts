import fs from 'node:fs/promises';
import {
  isAbsence,
  isSkippedEntry,
  type EntryStat,
  type IFsProbe,
  type ITreeWalker,
  type TreeWalkOptions,
  type WalkListener,
  type WalkResult,
  type WalkedEntry,
} from '../../shared/fs.contract.js';
import { comparePathComponents } from '../../shared/path-order.js';
import { BevelIgnoreStack } from './bevel-ignore.js';
import { walkFiles, walkTree } from './tree-walk.js';

/**
 * The one implementation of {@link ITreeWalker} and {@link IFsProbe}, over
 * node's filesystem. Stateless: the composition root makes one and hands it
 * to every module that reads the disk. See `shared/fs.contract.ts` for what
 * the walk promises; this file only keeps those promises.
 */
export class NodeFs implements ITreeWalker, IFsProbe {
  // ── ITreeWalker ───────────────────────────────────────────────────────────

  walk(root: string, options: TreeWalkOptions, listeners: readonly WalkListener[]): Promise<WalkResult> {
    return walkTree(this, BevelIgnoreStack.empty(), root, options, listeners);
  }

  walkKb(root: string, listeners: readonly WalkListener[], options: Omit<TreeWalkOptions, 'skip'> = {}): Promise<WalkResult> {
    return this.walk(root, { ...options, skip: (e) => isSkippedEntry(e.name) }, listeners);
  }

  walkFiles(root: string, match: (basename: string) => boolean, opts: { strict?: boolean } = {}): Promise<string[]> {
    return walkFiles(this, root, match, opts);
  }

  // ── IFsProbe ──────────────────────────────────────────────────────────────

  async exists(p: string): Promise<boolean> {
    return (await this.lstatOrNull(p)) !== null;
  }

  statOrNull(p: string): Promise<EntryStat | null> {
    return fs.stat(p).catch((err: unknown) => (isAbsence(err) ? null : Promise.reject(err)));
  }

  lstatOrNull(p: string): Promise<EntryStat | null> {
    return fs.lstat(p).catch((err: unknown) => (isAbsence(err) ? null : Promise.reject(err)));
  }

  async isDirectory(p: string): Promise<boolean> {
    return (await this.lstatOrNull(p))?.isDirectory() ?? false;
  }

  async listDir(p: string): Promise<WalkedEntry[] | null> {
    let raw: import('node:fs').Dirent[];
    try {
      raw = await fs.readdir(p, { withFileTypes: true });
    } catch (err) {
      if (isAbsence(err)) return null;
      throw err;
    }
    return raw.sort((a, b) => comparePathComponents(a.name, b.name));
  }

  async readTextFile(p: string): Promise<string> {
    return fs.readFile(p, 'utf-8');
  }

  async readJsonObject(p: string): Promise<Record<string, unknown> | null> {
    let text: string;
    try {
      text = await this.readTextFile(p);
    } catch (err) {
      if (isAbsence(err)) return null;
      throw err;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  }

  async freeBytes(p: string): Promise<number | null> {
    try {
      // `bavail`, not `bfree`: the blocks an unprivileged process may still
      // write, which is what a git run as this process will actually get.
      const stats = await fs.statfs(p);
      return Number(stats.bavail) * Number(stats.bsize);
    } catch {
      // A path that is not there, or a filesystem that cannot answer — the
      // contract's null: "cannot say", which the reader treats as not known
      // to be full rather than as full.
      return null;
    }
  }
}
