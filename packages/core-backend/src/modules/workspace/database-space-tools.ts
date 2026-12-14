/**
 * Spaces kept in the database, at the edge of the file tools.
 *
 * A personal space has no repository (D33): its files are nodes. The file
 * tools still read and write them, so an agent works with the tools it has.
 * A call whose path leads into such a space is answered here, before the
 * space paths are translated and before any handler runs, in the tool's
 * usual shape.
 *
 * Such a space has no branch and no draft. Whatever branch a call names, a
 * change applies at once, and the answer says so. What a file was before is
 * kept as a version.
 *
 * A personal space is its owner's alone (D118). To anyone else a path into
 * it answers as a path to nothing does: it is not said to exist.
 */
import { FOLDER_NODE_KIND } from '../node-projection/index.js';
import type { NodeRecord } from '../nodes/index.js';
import type { SpaceFiles } from '../space-files/index.js';
import type { ISpaceDirectory, SpaceView } from '../spaces/index.js';
import { ToolError, type ToolContext } from '../tool-helpers/index.js';
import { sliceContent } from './content-slice.js';
import { MISSING_LEAD, notFound } from './not-found.js';

/** The tool inputs that carry a path (the ones `tool-space-paths.ts` translates). */
const PATH_INPUTS = ['path', 'src', 'dest', 'destination'] as const;

/** At most this many matching lines from one `grep`. */
const GREP_MAX_MATCHES = 500;
/** A matching line is cut to this many characters, as `grep` cuts a file's. */
const GREP_LINE_CHARS = 300;
/** `delete_folder` names at most this many of the files it removes. */
const LISTED_FILES = 100;

const APPLIED_AT_ONCE = 'A personal space has no drafts: the change applies at once, whatever branch you named. The earlier text is kept as a version.';

export interface DatabaseSpaceToolsDeps {
  spaces: Pick<ISpaceDirectory, 'resolve' | 'spaces'>;
  files: SpaceFiles;
  kbDirName: string;
  /** Asked before a file is read: the deployment's read hook, as for a repository file. */
  beforeRead(ctx: ToolContext, branch: string, path: string): Promise<void>;
  /** Asked before a file is written: the deployment's write hook and the run's write policy, as for a repository file. */
  beforeWrite(ctx: ToolContext, branch: string, path: string): Promise<void>;
  /** `write_file`'s `mode` argument, read as the tool reads it. */
  modeOf(args: Record<string, unknown>): 'create' | 'overwrite' | 'update';
  /** `write_file`'s mode gate, as the tool applies it to a file. */
  decideWrite(mode: 'create' | 'overwrite' | 'update', path: string, exists: boolean): 'created' | 'replaced' | 'updated';
}

export interface DatabaseSpaceTools {
  /**
   * The answer of `tool` for a call whose path leads into a space kept in the
   * database, or undefined when no path of the call does and the tool's own
   * handler answers. `args` are the tool's arguments with their paths
   * normalised: each starts with `kbDirName`.
   */
  answer(tool: string, args: Record<string, unknown>, ctx: ToolContext): Promise<unknown> | undefined;
  /** A listing of the root, on any branch, with the caller's own such spaces added as folders. */
  withOwnSpaces<T>(result: T, args: Record<string, unknown>, ctx: ToolContext): Promise<T>;
}

/** A path of a call, placed: the space it leads into and the path inside it (`''`: the space itself). */
interface Placed {
  readonly value: string;
  readonly space: SpaceView;
  readonly path: string;
}

export function createDatabaseSpaceTools(deps: DatabaseSpaceToolsDeps): DatabaseSpaceTools {
  const { spaces, files, kbDirName } = deps;

  const isOwn = (space: SpaceView, ctx: ToolContext): boolean =>
    space.kind === 'personal' && space.ownerUserId != null && space.ownerUserId === ctx.user.id;

  /** Where `value` leads, when that is a space kept in the database; null for any other path. */
  const placeOf = (value: unknown, branch: string): Placed | null => {
    if (typeof value !== 'string' || !value.startsWith(`${kbDirName}/`)) return null;
    let address;
    try {
      address = spaces.resolve(branch, value.slice(kbDirName.length + 1).replace(/\/+$/, ''));
    } catch {
      // A path the resolver refuses is the handler's to refuse, in its own words.
      return null;
    }
    return address.space !== null && address.repositoryKey === null ? { value, space: address.space, path: address.path } : null;
  };

  const pathOf = (space: SpaceView, path: string): string => `${kbDirName}/${space.name}${path === '' ? '' : `/${path}`}`;

  const entryOf = (node: NodeRecord) =>
    node.kind === FOLDER_NODE_KIND
      ? { name: node.name, type: 'directory' as const, canWrite: true }
      : { name: node.name, type: 'file' as const, size: node.sizeBytes ?? 0, canWrite: true };

  /** The file at the place, or the tool's refusal: nothing there, or a folder. */
  const fileAt = async (at: Placed): Promise<NodeRecord> => {
    const node = await files.at(at.space.id, at.path);
    if (at.path === '' || node?.kind === FOLDER_NODE_KIND) {
      throw new ToolError(`"${at.value}" is a folder. List it with list_files.`, 400, { code: 'is_directory', path: at.value });
    }
    if (!node) throw notFound(at.value);
    return node;
  };

  /** Whether the place is a folder: the space itself, or a folder in it. Throws not-found for nothing there. */
  const isFolderAt = async (at: Placed, what?: string): Promise<boolean> => {
    if (at.path === '') return true;
    const node = await files.at(at.space.id, at.path);
    if (!node) throw notFound(at.value, what);
    return node.kind === FOLDER_NODE_KIND;
  };

  const list = async (at: Placed): Promise<unknown> => {
    if (!(await isFolderAt(at, 'Nothing to list'))) throw notFound(at.value, 'Nothing to list');
    return { path: at.value, entries: (await files.list(at.space.id, at.path)).map(entryOf) };
  };

  const read = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    const node = await fileAt(at);
    await deps.beforeRead(ctx, args.branch as string, at.value);
    const offset = typeof args.offset === 'number' ? args.offset : undefined;
    const limit = typeof args.limit === 'number' ? args.limit : undefined;
    return { path: at.value, content: sliceContent(node.content ?? '', offset, limit), canWrite: true };
  };

  const stat = async (at: Placed): Promise<unknown> => {
    const access = { read: true, write: true, download: true, owner: true };
    if (await isFolderAt(at)) {
      const top = at.path === '';
      return { name: top ? at.space.name : at.path.slice(at.path.lastIndexOf('/') + 1), type: 'directory', managed: false, movable: !top, deletable: !top, access };
    }
    const node = await fileAt(at);
    return {
      name: node.name,
      type: 'file',
      size: node.sizeBytes ?? 0,
      contentMode: 'text',
      textEditable: true,
      managed: false,
      movable: true,
      deletable: true,
      access,
    };
  };

  const grep = async (args: Record<string, unknown>, at: Placed): Promise<unknown> => {
    let pattern: RegExp;
    try {
      pattern = new RegExp(String(args.pattern), args.ignore_case === true ? 'i' : '');
    } catch (err) {
      throw new ToolError(`The pattern is not a regular expression: ${err instanceof Error ? err.message : String(err)}`, 400);
    }
    const searched = (await isFolderAt(at, 'Nothing to search')) ? await files.filesBelow(at.space.id, at.path) : [await fileAt(at)];
    const max = typeof args.max_results === 'number' ? Math.min(args.max_results, GREP_MAX_MATCHES) : GREP_MAX_MATCHES;
    const matches: Array<{ path: string; line: number; text: string }> = [];
    for (const node of searched) {
      const lines = (node.content ?? '').split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (!pattern.test(lines[i]!)) continue;
        if (matches.length === max) return { matches, truncated: true };
        matches.push({ path: pathOf(at.space, node.path!), line: i + 1, text: lines[i]!.slice(0, GREP_LINE_CHARS) });
      }
    }
    return { matches, truncated: false };
  };

  const write = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    if (typeof args.content !== 'string') throw new ToolError('`content` must be text.', 400);
    if (at.path === '') throw new ToolError(`"${at.value}" is a space, not a file.`, 400, { code: 'is_directory', path: at.value });
    const there = await files.at(at.space.id, at.path);
    const outcome = deps.decideWrite(deps.modeOf(args), at.value, there !== null);
    await deps.beforeWrite(ctx, args.branch as string, at.value);
    await files.write(at.space.id, at.path, args.content, ctx.user.id);
    return { path: at.value, bytes: Buffer.byteLength(args.content, 'utf-8'), outcome, note: APPLIED_AT_ONCE };
  };

  const edit = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    await deps.beforeRead(ctx, args.branch as string, at.value);
    const current = (await fileAt(at)).content ?? '';
    const oldStr = String(args.old_string ?? '');
    const newStr = String(args.new_string ?? '');
    // `split`/`join`, as `edit_file` edits a file: `String.replace` would read `$&` in `new_string` as a pattern.
    const pieces = oldStr ? current.split(oldStr) : [current];
    const count = pieces.length - 1;
    if (count === 0) throw new ToolError('old_string not found in the file.', 400);
    if (count > 1 && args.replace_all !== true) {
      throw new ToolError(`old_string appears ${count} times — add more context to make it unique, or set replace_all.`, 400);
    }
    await deps.beforeWrite(ctx, args.branch as string, at.value);
    await files.write(at.space.id, at.path, pieces.join(newStr), ctx.user.id);
    return { path: at.value, replaced: count, note: APPLIED_AT_ONCE };
  };

  const removeFile = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    await fileAt(at);
    await deps.beforeWrite(ctx, args.branch as string, at.value);
    await files.remove(at.space.id, at.path);
    return { path: at.value, deleted: true, note: APPLIED_AT_ONCE };
  };

  const removeFolder = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    if (at.path === '') throw new ToolError('A space is removed in its settings, not with delete_folder.', 400, { code: 'is_space', path: at.value });
    if (!(await isFolderAt(at))) throw new ToolError(`"${at.value}" is a file. Delete it with delete_file.`, 400, { code: 'not_a_directory', path: at.value });
    const inside = await files.filesBelow(at.space.id, at.path);
    const impact = {
      path: at.value,
      kind: 'folder',
      descendants: inside.length,
      files: inside.slice(0, LISTED_FILES).map((node) => pathOf(at.space, node.path!)),
      filesTruncated: inside.length > LISTED_FILES,
      allowed: true,
    };
    if (args.dryRun === true) return { ...impact, dryRun: true, message: 'Nothing was deleted: this was a dry run.' };
    if (inside.length > 0 && args.confirm !== true) {
      return { ...impact, confirmationRequired: true, message: 'Nothing was deleted: the folder is not empty. Call again with `confirm: true`.' };
    }
    await deps.beforeWrite(ctx, args.branch as string, at.value);
    await files.remove(at.space.id, at.path);
    return { ...impact, deleted: true, message: `Deleted the folder and ${inside.length} file(s). ${APPLIED_AT_ONCE}` };
  };

  const move = async (args: Record<string, unknown>, from: Placed, to: Placed | null, ctx: ToolContext): Promise<unknown> => {
    if (to === null || to.space.id !== from.space.id) {
      throw new ToolError('A file of a personal space moves inside that space only. To put it elsewhere, write it there and delete it here.', 400, {
        code: 'cross_space_move',
        path: from.value,
      });
    }
    if (from.path === '' || to.path === '') throw new ToolError('A space is renamed in its settings, not moved.', 400, { code: 'is_space', path: from.value });
    const folder = await isFolderAt(from);
    const descendants = folder ? (await files.filesBelow(from.space.id, from.path)).length : 1;
    const impact = { src: from.value, dest: to.value, kind: folder ? 'folder' : 'file', descendants, accessChanges: false, allowed: true };
    if (args.dryRun === true) return { ...impact, dryRun: true, message: 'Nothing was moved: this was a dry run.' };
    await deps.beforeWrite(ctx, args.branch as string, from.value);
    await deps.beforeWrite(ctx, args.branch as string, to.value);
    await files.move(from.space.id, from.path, to.path, ctx.user.id);
    return { ...impact, moved: true, message: `Moved. Links to it are not rewritten in a personal space. ${APPLIED_AT_ONCE}` };
  };

  const mkdir = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    if (at.path !== '') {
      await deps.beforeWrite(ctx, args.branch as string, at.value);
      await files.makeFolder(at.space.id, at.path, ctx.user.id);
    }
    return { path: at.value, created: true };
  };

  return {
    answer(tool, args, ctx) {
      const branch = typeof args.branch === 'string' ? args.branch : '';
      const placed = new Map<string, Placed | null>();
      const values: unknown[] = PATH_INPUTS.map((key) => args[key]);
      if (Array.isArray(args.files)) {
        for (const file of args.files) values.push(file && typeof file === 'object' ? (file as { path?: unknown }).path : undefined);
      }
      let first: Placed | null = null;
      for (const value of values) {
        if (typeof value !== 'string') continue;
        const at = placeOf(value, branch);
        placed.set(value, at);
        first ??= at;
      }
      if (first === null) return undefined;
      const here = first;
      const of = (key: string): Placed | null => (typeof args[key] === 'string' ? (placed.get(args[key] as string) ?? null) : null);
      return (async () => {
        // Somebody else's personal space answers as nothing does: with the
        // tool's own words for a missing place, or the answer says it is there.
        for (const at of placed.values()) if (at !== null && !isOwn(at.space, ctx)) throw notFound(at.value, MISSING_LEAD[tool]);
        const at = of('path');
        if (at !== null) {
          if (tool === 'list_files') return list(at);
          if (tool === 'read_file') return read(args, at, ctx);
          if (tool === 'file_stat') return stat(at);
          if (tool === 'grep') return grep(args, at);
          if (tool === 'write_file') return write(args, at, ctx);
          if (tool === 'edit_file') return edit(args, at, ctx);
          if (tool === 'delete_file') return removeFile(args, at, ctx);
          if (tool === 'delete_folder') return removeFolder(args, at, ctx);
          if (tool === 'mkdir') return mkdir(args, at, ctx);
        }
        const from = of('src');
        if (tool === 'move_file' && from !== null) return move(args, from, of('dest'), ctx);
        throw new ToolError(
          `"${here.value}" is in a personal space, which is kept in the database. Use read_file, list_files, file_stat, grep, ` +
            'write_file, edit_file, mkdir, move_file, delete_file or delete_folder there.',
          400,
          { code: 'database_space', path: here.value },
        );
      })();
    },

    async withOwnSpaces(result, args, ctx) {
      const listing = result as { entries?: Array<{ name: string }> } | null;
      if (!listing || !Array.isArray(listing.entries) || args.path !== kbDirName) return result;
      const taken = new Set(listing.entries.map((entry) => entry.name));
      const own = spaces
        .spaces()
        .filter((space) => space.repositoryKey === null && isOwn(space, ctx) && !taken.has(space.name))
        .map((space) => ({ name: space.name, type: 'directory' as const, canWrite: true }));
      return own.length === 0 ? result : ({ ...listing, entries: [...listing.entries, ...own] } as typeof result);
    },
  };
}
