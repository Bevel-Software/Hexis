/**
 * The file tools over nodes (build note 22).
 *
 * What a space holds on its default branch is its nodes, and the nodes are
 * the truth (D16, D21). A call whose path leads into a space, on that
 * space's default branch, is answered here: read from the nodes, and
 * changed through `SpaceFiles`, which queues the change for git when the
 * space is in a repository. A call on a draft is not answered here: a draft
 * is a git branch (D20), and the tool's own handler reads and writes it.
 *
 * A space kept in the database only (a personal space, D33) has no branch
 * and no draft: whatever branch a call names, a change applies at once, and
 * the answer says so. It is its owner's alone (D118). To anyone else a path
 * into it answers as a path to nothing does: it is not said to exist.
 *
 * A space in a repository asks the read and write rules of the path, as the
 * handlers do. A file whose content a node does not keep (a document, an
 * image, anything not text, a text above 4 MiB) is read by the tool's own
 * handler from git: {@link IN_GIT}.
 */
import { branchForWorkspaceId } from '../../shared/workspace-id.js';
import { ACCESS_FILE_REFUSAL, PathHeldError, isAccessFile } from '../kb-fs/index.js';
import { FOLDER_NODE_KIND } from '../node-projection/index.js';
import { NODE_ADDRESS_ROOT, type NodeRecord } from '../nodes/index.js';
import type { SpaceFiles } from '../space-files/index.js';
import type { ISpaceDirectory, SpaceView } from '../spaces/index.js';
import { ToolError, type ToolContext } from '../tool-helpers/index.js';
import { sliceContent } from './content-slice.js';
import { MISSING_LEAD, notFound } from './not-found.js';
import { planMoveLinks } from './move-links.js';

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
  spaces: Pick<ISpaceDirectory, 'resolve' | 'spaces' | 'spacePathOf'>;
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
  /** Whether `branch`, a branch reference, is the default branch of its repository. */
  isDefaultBranch(branch: string): boolean;
  /** The default branch of the repository with this key, as a branch reference; `''` when it is not known here. */
  defaultBranchOf(repositoryKey: string): string;
  /** The workspace of a branch: what the access rules of a repository path are asked by. */
  workspaceIdOf(branch: string): string;
  /** The read and write rules of a repository path. */
  access: {
    canRead(workspaceId: string, userEmail: string, repoPath: string): Promise<boolean>;
    canWrite(workspaceId: string, userEmail: string, repoPath: string): Promise<boolean>;
  };
  /** Refuses text written at `path` when its kind is not text (a document, an image), as `write_file` refuses it. */
  assertTextWritable?(path: string): void;
  /**
   * The text to search of a document (a Word, PDF or email file) on a
   * default branch: its extraction, made once and kept (D45). Null: not a
   * document, or nothing in it can be searched. `later`: its text is not
   * extracted yet and `budget.left`, the extractions this call may still
   * make, ran out. `path` starts with `kbDirName` and is the repository's.
   */
  documentText?(ctx: ToolContext, branch: string, path: string, budget: { left: number }): Promise<string | null | 'later'>;
  /** Whether a file of this name is a document (a Word, PDF or email file): read and searched as its extraction. */
  isDocument?(path: string): boolean;
}

/** How many documents one search may extract: the ones extracted before cost nothing. */
const DOCUMENTS_EXTRACTED_PER_GREP = 20;

/**
 * The answer for a file whose content is not kept in its node: the tool's
 * own handler reads it from git.
 */
export const IN_GIT = Symbol('the content is in git, not in the node');

/**
 * `grep` of one space as the draft the call names holds it, by the tool's
 * own handler: at most `max` matches. Null when the space's repository has
 * no such draft.
 */
export type SearchOnDraft = (
  spacePath: string,
  max: number,
) => Promise<{ matches: { path: string; line: number; text: string }[]; truncated: boolean } | null>;

export interface DatabaseSpaceTools {
  /**
   * The answer of `tool` for a call whose path leads into a space kept in the
   * database, or undefined when no path of the call does and the tool's own
   * handler answers. `args` are the tool's arguments with their paths
   * normalised: each starts with `kbDirName`.
   */
  answer(tool: string, args: Record<string, unknown>, ctx: ToolContext, onDraft?: SearchOnDraft): Promise<unknown> | undefined;
  /** A listing of the root, on any branch, with the caller's own such spaces added as folders. */
  withOwnSpaces<T>(result: T, args: Record<string, unknown>, ctx: ToolContext): Promise<T>;
}

/** A path of a call, placed: the space it leads into and the path inside it (`''`: the space itself). */
interface Placed {
  readonly value: string;
  readonly space: SpaceView;
  /** The path inside the space. */
  readonly path: string;
  /** For a space in a repository: where its rules are asked. Null for a space kept in the database. */
  readonly inRepository: { readonly workspaceId: string; readonly path: string } | null;
}

export function createDatabaseSpaceTools(deps: DatabaseSpaceToolsDeps): DatabaseSpaceTools {
  const { spaces, files, kbDirName } = deps;

  const isOwn = (space: SpaceView, ctx: ToolContext): boolean =>
    space.kind === 'personal' && space.ownerUserId != null && space.ownerUserId === ctx.user.id;

  /**
   * Where `value` leads, when that is a space on its default branch (any
   * branch, for a space kept in the database); null for any other path.
   */
  const placeOf = (value: unknown, branch: string): Placed | null => {
    if (typeof value !== 'string' || !value.startsWith(`${kbDirName}/`)) return null;
    let address;
    try {
      address = spaces.resolve(branch, value.slice(kbDirName.length + 1).replace(/\/+$/, ''));
    } catch {
      // A path the resolver refuses is the handler's to refuse, in its own words.
      return null;
    }
    const { space } = address;
    if (space === null) return null;
    if (address.repositoryKey === null) return { value, space, path: address.path, inRepository: null };
    // A draft is a git branch: the tool's own handler answers it.
    if (!deps.isDefaultBranch(address.branch)) return null;
    // The resolver answers the path from the repository's root; the nodes are kept by the path inside the space.
    const inside = space.folder === '' ? address.path : address.path === space.folder ? '' : address.path.slice(space.folder.length + 1);
    return { value, space, path: inside, inRepository: { workspaceId: deps.workspaceIdOf(address.branch), path: address.path } };
  };

  /** Who changes a space in a repository: the commit's author. */
  const changeBy = (ctx: ToolContext) => ({
    author: { name: ctx.user.name, email: ctx.user.email },
    ...(ctx.user.madeBy ? { madeBy: ctx.user.madeBy } : {}),
  });

  /** What the answer adds for a space that has no drafts. */
  const noteOf = (at: Placed): { note?: string } => (at.inRepository === null ? { note: APPLIED_AT_ONCE } : {});

  const mayRead = async (at: Placed, ctx: ToolContext, repoPath = at.inRepository?.path): Promise<boolean> =>
    at.inRepository === null || (await deps.access.canRead(at.inRepository.workspaceId, ctx.user.email, repoPath!));
  const mayWrite = async (at: Placed, ctx: ToolContext, repoPath = at.inRepository?.path): Promise<boolean> =>
    at.inRepository === null || (await deps.access.canWrite(at.inRepository.workspaceId, ctx.user.email, repoPath!));
  const assertMayRead = async (at: Placed, ctx: ToolContext): Promise<void> => {
    if (!(await mayRead(at, ctx))) throw new ToolError(`You don't have permission to read "${at.value}".`, 403);
  };
  const assertMayWrite = async (at: Placed, ctx: ToolContext): Promise<void> => {
    if (!(await mayWrite(at, ctx))) throw new ToolError(`You don't have permission to write "${at.value}".`, 403);
  };
  /** An `access.md` of a space in a repository is written by Hexis from the rules: no person or agent writes, moves or deletes one. */
  const assertNotAccessFile = (at: Placed): void => {
    if (at.inRepository !== null && isAccessFile(at.path)) {
      throw new ToolError(ACCESS_FILE_REFUSAL, 409, { kind: 'access-file-not-edited', path: at.value });
    }
  };
  /** Text over a file whose kind is not text (a document, an image) in a space in a repository: refused, as `write_file` refuses it. */
  const assertTextWritable = (at: Placed): void => {
    if (at.inRepository !== null) deps.assertTextWritable?.(at.value);
  };
  /** The repository path of a node of the place's space. */
  const repoPathOf = (at: Placed, node: NodeRecord): string => (at.space.folder === '' ? node.path! : `${at.space.folder}/${node.path!}`);

  const pathOf = (space: SpaceView, path: string): string => `${kbDirName}/${space.name}${path === '' ? '' : `/${path}`}`;

  /**
   * Before a change at `at`: the deployment's write hook and the run's write
   * policy, then the editor's lock. A file another person is editing is
   * theirs until they let it go, as for every tool write (`PathHeldError`,
   * a 409): the file itself, and for a folder every file below it. A space
   * kept in the database has no editor locks.
   */
  const guardWrite = async (ctx: ToolContext, branch: string, at: Placed): Promise<void> => {
    await deps.beforeWrite(ctx, branch, at.value);
    if (at.inRepository === null) return;
    const { workspaceId } = at.inRepository;
    const node = at.path === '' ? null : await files.at(at.space.id, at.path);
    const repoPaths =
      node?.kind === FOLDER_NODE_KIND ? (await files.filesBelow(at.space.id, at.path)).map((file) => repoPathOf(at, file)) : [at.inRepository.path];
    for (const repoPath of repoPaths) {
      const wsPath = `${kbDirName}/${repoPath}`;
      const held = await ctx.versionControlService.getLock(workspaceId, branchForWorkspaceId(workspaceId), wsPath);
      if (held && held.holderUserId !== ctx.user.id) throw new PathHeldError(wsPath, held.holderName);
    }
  };

  const entryOf = (node: NodeRecord) =>
    node.kind === FOLDER_NODE_KIND
      ? { name: node.name, type: 'directory' as const, canWrite: true }
      : { name: node.name, type: 'file' as const, size: node.sizeBytes ?? 0, canWrite: true };

  /** The file at the place, or the tool's refusal: nothing there, or a folder. */
  const fileAt = async (at: Placed, what?: string): Promise<NodeRecord> => {
    const node = await files.at(at.space.id, at.path);
    if (at.path === '' || node?.kind === FOLDER_NODE_KIND) {
      throw new ToolError(`"${at.value}" is a folder. List it with list_files.`, 400, { code: 'is_directory', path: at.value });
    }
    if (!node) throw notFound(at.value, what);
    return node;
  };

  /** Whether the place is a folder: the space itself, or a folder in it. Throws not-found for nothing there. */
  const isFolderAt = async (at: Placed, what?: string): Promise<boolean> => {
    if (at.path === '') return true;
    const node = await files.at(at.space.id, at.path);
    if (!node) throw notFound(at.value, what);
    return node.kind === FOLDER_NODE_KIND;
  };

  /** Whether a file somewhere below this folder of a space in a repository is the caller's to read. */
  const holdsReadable = async (at: Placed, ctx: ToolContext, folder: string): Promise<boolean> => {
    for (const below of await files.filesBelow(at.space.id, folder)) {
      if (await mayRead(at, ctx, repoPathOf(at, below))) return true;
    }
    return false;
  };

  const list = async (at: Placed, ctx: ToolContext): Promise<unknown> => {
    // A folder closed to the caller is still theirs to walk when a file
    // below it is theirs to read: it lists the way to that file and no more.
    if (at.inRepository === null || !(await mayRead(at, ctx))) {
      if (at.inRepository === null || !(await holdsReadable(at, ctx, at.path))) await assertMayRead(at, ctx);
    }
    if (!(await isFolderAt(at, 'Nothing to list'))) throw notFound(at.value, 'Nothing to list');
    const nodes = await files.list(at.space.id, at.path);
    if (at.inRepository === null) return { path: at.value, entries: nodes.map(entryOf) };
    // A file is named only to who may read it. So is a folder, unless
    // something below it is theirs to read: the name of a folder closed to
    // a person tells them it exists, and whose it is.
    const entries = [];
    for (const node of nodes) {
      const repoPath = repoPathOf(at, node);
      if (!(await mayRead(at, ctx, repoPath))) {
        if (node.kind !== FOLDER_NODE_KIND || node.path === null) continue;
        if (!(await holdsReadable(at, ctx, node.path))) continue;
      }
      entries.push({ ...entryOf(node), canWrite: await mayWrite(at, ctx, repoPath) });
    }
    return { path: at.value, entries };
  };

  const read = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    await assertMayRead(at, ctx);
    const node = await fileAt(at);
    // A document is read as its extraction, by the tool's own handler, whatever its node keeps (an email file is text).
    if (node.content === null || (at.inRepository !== null && deps.isDocument?.(at.value))) return IN_GIT;
    await deps.beforeRead(ctx, args.branch as string, at.value);
    const offset = typeof args.offset === 'number' ? args.offset : undefined;
    const limit = typeof args.limit === 'number' ? args.limit : undefined;
    return { path: at.value, content: sliceContent(node.content, offset, limit), canWrite: await mayWrite(at, ctx) };
  };

  const stat = async (at: Placed): Promise<unknown> => {
    // What a repository path's rules, locks and kind say is the handler's own answer.
    if (at.inRepository !== null) return IN_GIT;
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

  type GrepMatch = { path: string; line: number; text: string };

  const grepPatternOf = (args: Record<string, unknown>): RegExp => {
    try {
      return new RegExp(String(args.pattern), args.ignore_case === true ? 'i' : '');
    } catch (err) {
      throw new ToolError(`The pattern is not a regular expression: ${err instanceof Error ? err.message : String(err)}`, 400);
    }
  };
  const grepMaxOf = (args: Record<string, unknown>): number =>
    typeof args.max_results === 'number' ? Math.min(args.max_results, GREP_MAX_MATCHES) : GREP_MAX_MATCHES;

  /** The matching lines of the files at and below `at`, added to `matches`; false when `max` was reached and more is left. */
  const grepInto = async (matches: GrepMatch[], max: number, pattern: RegExp, at: Placed, ctx: ToolContext, docs: DocumentSearch): Promise<boolean> => {
    const searched = (await isFolderAt(at, 'Nothing to search')) ? await files.filesBelow(at.space.id, at.path) : [await fileAt(at)];
    for (const node of searched) {
      if (!(await mayRead(at, ctx, repoPathOf(at, node)))) continue;
      let text = node.content;
      const repoPath = `${kbDirName}/${repoPathOf(at, node)}`;
      if (deps.documentText && at.inRepository !== null && deps.isDocument?.(repoPath)) {
        // A document of a space in a repository is searched by its extraction, as read_file shows it, whatever its node
        // keeps. One that cannot be read holds nothing to search: its raw bytes are never searched as text.
        const found = await deps.documentText(ctx, branchForWorkspaceId(at.inRepository.workspaceId), repoPath, docs);
        if (found === 'later') docs.later++;
        if (found === null || found === 'later') continue;
        text = found;
      }
      // No text in its node, and no document: nothing to search.
      if (text === null) continue;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (!pattern.test(lines[i]!)) continue;
        if (matches.length === max) return false;
        matches.push({ path: pathOf(at.space, node.path!), line: i + 1, text: lines[i]!.slice(0, GREP_LINE_CHARS) });
      }
    }
    return true;
  };

  /** What one search may still extract, and how many documents it had to leave for a later call. */
  type DocumentSearch = { left: number; later: number };
  const newDocumentSearch = (): DocumentSearch => ({ left: DOCUMENTS_EXTRACTED_PER_GREP, later: 0 });
  /** Said with the answer when documents were left unsearched: no match in them is not known yet. */
  const laterNote = (docs: DocumentSearch): { note?: string } =>
    docs.later === 0
      ? {}
      : {
          note:
            `${docs.later} document${docs.later === 1 ? ' was' : 's were'} not searched: their text is not extracted yet, and one search extracts ` +
            `at most ${DOCUMENTS_EXTRACTED_PER_GREP}. Run the search again to cover them.`,
        };

  const grep = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    await assertMayRead(at, ctx);
    const matches: GrepMatch[] = [];
    const docs = newDocumentSearch();
    const whole = await grepInto(matches, grepMaxOf(args), grepPatternOf(args), at, ctx, docs);
    return { matches, truncated: !whole, ...laterNote(docs) };
  };

  /**
   * A search of the root: every space the caller may read, in the order of
   * their names. A draft holds changes to the spaces of one repository:
   * those spaces are searched as the draft holds them (`onDraft`, the tool's
   * own handler), and every other space as its default branch does.
   */
  const grepEverySpace = async (args: Record<string, unknown>, ctx: ToolContext, onDraft?: SearchOnDraft): Promise<unknown> => {
    const pattern = grepPatternOf(args);
    const max = grepMaxOf(args);
    const matches: GrepMatch[] = [];
    const docs = newDocumentSearch();
    const everywhere = [...spaces.spaces()].sort((a, b) => a.name.localeCompare(b.name));
    for (const space of everywhere) {
      const defaultBranch = space.repositoryKey === null ? String(args.branch) : deps.defaultBranchOf(space.repositoryKey);
      if (!defaultBranch) continue;
      if (onDraft && space.repositoryKey !== null) {
        // The branch the call names, in this space's repository: a draft of
        // it when it is not its default branch. A reference to another
        // repository's draft is not one of this repository.
        let named: string | null = null;
        try {
          named = spaces.resolve(String(args.branch ?? ''), space.name).branch;
        } catch {
          named = null;
        }
        if (named !== null && !deps.isDefaultBranch(named)) {
          // Null: this repository has no such draft, and the space is searched as its default branch holds it.
          const onIt = await onDraft(`${kbDirName}/${space.name}`, max - matches.length);
          if (onIt !== null) {
            matches.push(...onIt.matches.slice(0, max - matches.length));
            if (onIt.truncated || matches.length >= max) return { matches, truncated: true };
            continue;
          }
        }
      }
      const at = placeOf(`${kbDirName}/${space.name}`, defaultBranch);
      if (at === null) continue;
      // Somebody else's personal space, or a space the caller may not read at its top, is not there for them.
      if (at.inRepository === null ? !isOwn(space, ctx) : !(await mayRead(at, ctx))) continue;
      if (!(await grepInto(matches, max, pattern, at, ctx, docs))) return { matches, truncated: true, ...laterNote(docs) };
    }
    return { matches, truncated: false, ...laterNote(docs) };
  };

  const write = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    if (typeof args.content !== 'string') throw new ToolError('`content` must be text.', 400);
    if (at.path === '') throw new ToolError(`"${at.value}" is a space, not a file.`, 400, { code: 'is_directory', path: at.value });
    assertNotAccessFile(at);
    await assertMayWrite(at, ctx);
    assertTextWritable(at);
    const there = await files.at(at.space.id, at.path);
    const outcome = deps.decideWrite(deps.modeOf(args), at.value, there !== null);
    await guardWrite(ctx, args.branch as string, at);
    await files.write(at.space.id, at.path, args.content, ctx.user.id, changeBy(ctx));
    return { path: at.value, bytes: Buffer.byteLength(args.content, 'utf-8'), outcome, ...noteOf(at) };
  };

  const edit = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    assertNotAccessFile(at);
    await assertMayWrite(at, ctx);
    // An edit tells what the file holds (whether `old_string` is in it): who may not read it may not edit it, as the lock refuses it.
    await assertMayRead(at, ctx);
    await deps.beforeRead(ctx, args.branch as string, at.value);
    const node = await fileAt(at);
    if (node.content === null) throw new ToolError(`"${at.value}" is not a text file, so it cannot be edited as text.`, 400, { kind: 'binary_not_writable', path: at.value });
    const current = node.content;
    const oldStr = String(args.old_string ?? '');
    const newStr = String(args.new_string ?? '');
    // `split`/`join`, as `edit_file` edits a file: `String.replace` would read `$&` in `new_string` as a pattern.
    const pieces = oldStr ? current.split(oldStr) : [current];
    const count = pieces.length - 1;
    if (count === 0) throw new ToolError('old_string not found in the file.', 400);
    if (count > 1 && args.replace_all !== true) {
      throw new ToolError(`old_string appears ${count} times — add more context to make it unique, or set replace_all.`, 400);
    }
    await guardWrite(ctx, args.branch as string, at);
    // Only over the text the edit was made from: a change that landed since (another edit, a move that rewrote a link) is not written over.
    await files.write(at.space.id, at.path, pieces.join(newStr), ctx.user.id, changeBy(ctx), { content: current });
    return { path: at.value, replaced: count, ...noteOf(at) };
  };

  const removeFile = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    assertNotAccessFile(at);
    await assertMayWrite(at, ctx);
    await fileAt(at, MISSING_LEAD.delete_file);
    await guardWrite(ctx, args.branch as string, at);
    await files.remove(at.space.id, at.path, changeBy(ctx));
    return { path: at.value, deleted: true, ...noteOf(at) };
  };

  /** Every file of a folder must be the caller's to write, or none of it goes. */
  const assertMayWriteAll = async (at: Placed, ctx: ToolContext, inside: readonly NodeRecord[]): Promise<void> => {
    await assertMayWrite(at, ctx);
    for (const node of inside) {
      if (!(await mayWrite(at, ctx, repoPathOf(at, node)))) {
        throw new ToolError(`You don't have permission to write "${pathOf(at.space, node.path!)}", which is in "${at.value}".`, 403);
      }
    }
  };

  const removeFolder = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    if (at.path === '') throw new ToolError('A space is removed in its settings, not with delete_folder.', 400, { code: 'is_space', path: at.value });
    if (!(await isFolderAt(at, MISSING_LEAD.delete_folder))) throw new ToolError(`"${at.value}" is a file. Delete it with delete_file.`, 400, { code: 'not_a_directory', path: at.value });
    const inside = await files.filesBelow(at.space.id, at.path);
    await assertMayWriteAll(at, ctx, inside);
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
    await guardWrite(ctx, args.branch as string, at);
    await files.remove(at.space.id, at.path, changeBy(ctx));
    const said = at.inRepository === null ? ` ${APPLIED_AT_ONCE}` : '';
    return { ...impact, deleted: true, message: `Deleted the folder and ${inside.length} file(s).${said}` };
  };

  const move = async (args: Record<string, unknown>, from: Placed, to: Placed | null, ctx: ToolContext): Promise<unknown> => {
    // A destination in no space is no other space: the resolver's own refusal names it.
    if (to === null && typeof args.dest === 'string' && args.dest.startsWith(`${kbDirName}/`)) {
      const rel = args.dest.slice(kbDirName.length + 1);
      if (rel.split('/')[0] !== NODE_ADDRESS_ROOT) {
        try {
          spaces.resolve(String(args.branch ?? ''), rel);
        } catch (err) {
          if ((err as { payload?: { kind?: unknown } }).payload?.kind === 'space-not-found') throw err;
        }
      }
    }
    if (to === null || to.space.id !== from.space.id) {
      throw new ToolError('A file moves inside its space only. To put it in another space, write it there and delete it here.', 400, {
        code: 'cross_space_move',
        path: from.value,
      });
    }
    if (from.path === '' || to.path === '') throw new ToolError('A space is renamed in its settings, not moved.', 400, { code: 'is_space', path: from.value });
    const folder = await isFolderAt(from, MISSING_LEAD.move_file);
    if (!folder) {
      assertNotAccessFile(from);
      assertNotAccessFile(to);
    }
    const inside = folder ? await files.filesBelow(from.space.id, from.path) : [];
    await assertMayWriteAll(from, ctx, inside);
    await assertMayWrite(to, ctx);
    // Links by path are rewritten with the move, in the one change: those in
    // the moved files and those in the space's other pages that point at
    // them. The plan is the same on a dry run and on the move.
    const branch = args.branch as string;
    const linkPlan = args.rewriteLinks !== false ? await planLinksOf(from, to, branch, ctx) : undefined;
    const impact = {
      src: from.value,
      dest: to.value,
      kind: folder ? 'folder' : 'file',
      descendants: folder ? inside.length : 1,
      accessChanges: false,
      allowed: linkPlan?.overCap === undefined,
      ...(linkPlan?.overCap !== undefined ? { reason: linkPlan.overCap } : {}),
      ...(linkPlan ? { links: linkPlan.report } : {}),
    };
    if (args.dryRun === true) return { ...impact, dryRun: true, message: 'Nothing was moved: this was a dry run.' };
    if (linkPlan?.overCap !== undefined) throw new ToolError(linkPlan.overCap, 400);
    await guardWrite(ctx, branch, from);
    await guardWrite(ctx, branch, to);
    const by = changeBy(ctx);
    const prefix = `${pathOf(from.space, '')}/`;
    await files.change(from.space.id, by, `Move ${from.path} to ${to.path}`.slice(0, 200), async () => {
      await files.move(from.space.id, from.path, to.path, ctx.user.id, by);
      const edits = linkPlan?.edits ?? [];
      if (edits.length === 0) return;
      try {
        // Each page must still hold the text its edit was computed from, or nothing is moved.
        await files.writeMany(
          from.space.id,
          edits.map((e) => ({ path: e.path.slice(prefix.length), content: e.content, expect: { content: e.original } })),
          ctx.user.id,
          by,
        );
      } catch (err) {
        if ((err as { payload?: { kind?: unknown } }).payload?.kind === 'space-file-stale') {
          throw new ToolError('A page changed while the move was being planned, so nothing was moved. Run the move again.', 409);
        }
        throw err;
      }
    });
    const said = from.inRepository === null ? ` ${APPLIED_AT_ONCE}` : '';
    return { ...impact, moved: true, message: `Moved.${said}` };
  };

  /** The link rewrite of a move inside one space (`planMoveLinks`), over the space's pages as its nodes hold them. */
  const planLinksOf = async (from: Placed, to: Placed, branch: string, ctx: ToolContext) => {
    const nodes = new Map((await files.filesBelow(from.space.id, '')).map((node) => [pathOf(from.space, node.path!), node]));
    const prefix = `${pathOf(from.space, '')}/`;
    // Where the rules of a page are asked, by its path as the caller sees it (where it is now, or where the move puts it).
    const rulesPathOf = (shown: string): string => {
      const inSpace = shown.slice(prefix.length);
      return from.space.folder === '' ? inSpace : `${from.space.folder}/${inSpace}`;
    };
    return planMoveLinks({
      src: pathOf(from.space, from.path),
      dest: pathOf(to.space, to.path),
      branch,
      kbDirName,
      // The paths here are by space. A root link written before spaces names
      // its file from the repository's root: read as the same file by its
      // space, and written by its space from then on, as on a draft.
      rooted: {
        read: (path) => {
          const key = from.space.repositoryKey;
          if (key === null || !path.startsWith(`${kbDirName}/`)) return path;
          const below = path.slice(kbDirName.length + 1);
          let named: ReturnType<ISpaceDirectory['resolve']> | null = null;
          try {
            named = spaces.resolve(branch, below);
          } catch {
            // Its first part is no space's name: a path from the repository's root, translated below.
          }
          if (named?.space) {
            if (!named.viaFormerName) return path;
            // A space's former name: the same file, by the space's name now.
            const slash = below.indexOf('/');
            return `${kbDirName}/${named.space.name}${slash < 0 ? '' : below.slice(slash)}`;
          }
          const bySpace = spaces.spacePathOf(key, below);
          return bySpace === null ? path : `${kbDirName}/${bySpace}`;
        },
        write: (path) => path,
      },
      allFiles: [...nodes.keys()],
      canRead: async (paths) => new Map(await Promise.all(paths.map(async (p) => [p, await mayRead(from, ctx, rulesPathOf(p))] as const))),
      writeBlocked: async (paths) => {
        const blocked: string[] = [];
        for (const p of paths) if (!(await mayWrite(from, ctx, rulesPathOf(p)))) blocked.push(p);
        return blocked;
      },
      readText: async (p) => {
        const text = nodes.get(p)?.content;
        if (typeof text !== 'string') throw Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), { code: 'ENOENT' });
        return text;
      },
      readRefused: (p) => deps.beforeRead(ctx, branch, p).then(() => false, () => true),
      writeRefusal: (_lockAt, p) => deps.beforeWrite(ctx, branch, p).then(() => null, (err: unknown) => (err instanceof Error ? err.message : String(err))),
    });
  };

  /**
   * `write_files`: every file that may be written lands as ONE change per
   * space (one commit, for a space in a repository). A path that is refused
   * is that path's outcome, and the others still land.
   */
  const writeMany = async (args: Record<string, unknown>, places: ReadonlyArray<Placed>, ctx: ToolContext): Promise<unknown> => {
    const given = args.files as Array<{ path: string; content: unknown }>;
    const mode = deps.modeOf(args);
    const outcomes: Record<string, unknown>[] = [];
    const bySpace = new Map<string, Array<{ path: string; content: string }>>();
    for (const [i, file] of given.entries()) {
      const at = places[i]!;
      const entry: Record<string, unknown> = { path: file.path };
      outcomes.push(entry);
      try {
        if (typeof file.content !== 'string') throw new ToolError('`content` must be text.', 400, { code: 'binary_not_writable', path: at.value });
        if (at.path === '') throw new ToolError(`"${at.value}" is a space, not a file.`, 400, { code: 'is_directory', path: at.value });
        assertNotAccessFile(at);
        await assertMayWrite(at, ctx);
        assertTextWritable(at);
        await guardWrite(ctx, args.branch as string, at);
        const writes = bySpace.get(at.space.id) ?? [];
        // An earlier entry of this batch counts as existing: two `create` entries for one path are a mistake.
        const exists = writes.some((write) => write.path === at.path) || (await files.at(at.space.id, at.path)) !== null;
        entry.outcome = deps.decideWrite(mode, at.value, exists);
        writes.push({ path: at.path, content: file.content });
        bySpace.set(at.space.id, writes);
      } catch (err) {
        if (!(err instanceof ToolError)) throw err;
        const details = (err.details ?? {}) as { code?: string; kind?: string };
        entry.outcome = 'refused';
        entry.error = details.code ?? details.kind ?? (err.status === 403 ? 'forbidden' : 'refused');
        entry.message = err.message;
      }
    }
    for (const [spaceId, writes] of bySpace) await files.writeMany(spaceId, writes, ctx.user.id, changeBy(ctx));
    return { count: outcomes.filter((entry) => entry.outcome !== 'refused').length, files: outcomes };
  };

  /**
   * `copy_file`: the text of a file, or of every file of a folder, written
   * at a place where nothing is. Whatever a node does not keep the text of,
   * and a dry run in a space that has git, is the tool's own handler's.
   */
  const copy = async (args: Record<string, unknown>, from: Placed, to: Placed, ctx: ToolContext): Promise<unknown> => {
    const inGit = from.inRepository !== null || to.inRepository !== null;
    if (args.dryRun === true && inGit) return IN_GIT;
    await assertMayRead(from, ctx);
    const folder = await isFolderAt(from, 'Nothing to copy');
    const sources = folder ? await files.filesBelow(from.space.id, from.path) : [await fileAt(from)];
    for (const node of sources) {
      if (!(await mayRead(from, ctx, repoPathOf(from, node)))) {
        throw new ToolError(`You don't have permission to read "${pathOf(from.space, node.path!)}".`, 403);
      }
    }
    if (sources.some((node) => node.content === null)) {
      if (inGit) return IN_GIT;
      throw new ToolError(`"${from.value}" holds a file that is not text, which a personal space cannot keep.`, 400, { code: 'binary_not_writable', path: from.value });
    }
    if (to.path === '') throw new ToolError(`"${to.value}" is a space: name the place inside it.`, 400, { code: 'is_directory', path: to.value });
    if (!folder) assertNotAccessFile(to);
    await assertMayWrite(to, ctx);
    if ((await files.at(to.space.id, to.path)) !== null) {
      throw new ToolError(`"${to.value}" already exists. A copy never overwrites: choose another destination.`, 409, { code: 'exists', path: to.value });
    }
    if (args.dryRun === true) return { src: from.value, dest: to.value, kind: folder ? 'folder' : 'file', descendants: sources.length, accessChanges: false, allowed: true, dryRun: true, copied: false };
    await deps.beforeRead(ctx, args.branch as string, from.value);
    await guardWrite(ctx, args.branch as string, to);
    const writes = sources
      .map((node) => ({
        path: folder ? `${to.path}${node.path!.slice(from.path.length)}` : to.path,
        content: node.content!,
      }))
      // A folder's access.md is written by Hexis from the rules: it is not copied (git never takes one from a person).
      .filter((write) => !(folder && to.inRepository !== null && isAccessFile(write.path)));
    await files.writeMany(to.space.id, writes, ctx.user.id, changeBy(ctx));
    return { src: from.value, dest: to.value, copied: true };
  };

  const mkdir = async (args: Record<string, unknown>, at: Placed, ctx: ToolContext): Promise<unknown> => {
    if (at.path !== '') {
      await assertMayWrite(at, ctx);
      await guardWrite(ctx, args.branch as string, at);
      await files.makeFolder(at.space.id, at.path, ctx.user.id, changeBy(ctx));
    }
    return { path: at.value, created: true };
  };

  return {
    answer(tool, args, ctx, onDraft) {
      const branch = typeof args.branch === 'string' ? args.branch : '';
      // A search that names no place, or the root, is a search of every space.
      if (tool === 'grep' && (args.path === undefined || args.path === '' || args.path === kbDirName)) return grepEverySpace(args, ctx, onDraft);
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
      // A batch is answered here only when every file of it is: one that
      // names a draft, or a place in no space, leaves the batch to the handler.
      const batch =
        tool === 'write_files' && Array.isArray(args.files)
          ? (args.files as Array<{ path?: unknown }>).map((file) => (typeof file?.path === 'string' ? (placed.get(file.path) ?? null) : null))
          : null;
      if (batch?.some((at) => at === null)) return undefined;
      const here = first;
      const of = (key: string): Placed | null => (typeof args[key] === 'string' ? (placed.get(args[key] as string) ?? null) : null);
      return (async () => {
        // Somebody else's personal space answers as nothing does: with the
        // tool's own words for a missing place, or the answer says it is there.
        // The tool's opening clause is about what it acts on, never about a destination.
        const destination = of('dest');
        for (const at of placed.values()) {
          if (at !== null && at.inRepository === null && !isOwn(at.space, ctx)) throw notFound(at.value, at === destination ? undefined : MISSING_LEAD[tool]);
        }
        if (batch) return writeMany(args, batch as Placed[], ctx);
        const at = of('path');
        if (at !== null) {
          if (tool === 'list_files') return list(at, ctx);
          if (tool === 'read_file') return read(args, at, ctx);
          if (tool === 'file_stat') return stat(at);
          if (tool === 'grep') return grep(args, at, ctx);
          if (tool === 'write_file') return write(args, at, ctx);
          if (tool === 'edit_file') return edit(args, at, ctx);
          if (tool === 'delete_file') return removeFile(args, at, ctx);
          if (tool === 'delete_folder') return removeFolder(args, at, ctx);
          if (tool === 'mkdir') return mkdir(args, at, ctx);
        }
        const from = of('src');
        if (tool === 'move_file' && from !== null) return move(args, from, of('dest'), ctx);
        const to = of('dest');
        if (tool === 'copy_file' && from !== null && to !== null) return copy(args, from, to, ctx);
        // A tool not written over nodes yet, in a space that has git: its own handler.
        if (here.inRepository !== null) return IN_GIT;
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
