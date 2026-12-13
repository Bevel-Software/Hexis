/**
 * Node addresses at the edge of the file tools.
 *
 * A node outside any space (a role, a group) is addressed
 * `<kbDirName>/Nodes/<Kind>/<id>`. It is no file of a branch: it is kept in
 * the database, the same on every branch, and a change applies at once. The
 * file tools still read and write it, so an agent works with the tools it
 * has. A call that names such an address is answered here, before the space
 * paths are translated and before any handler runs: what the kind's entry in
 * the registry (`nodes/node-addresses.ts`) says is turned into the tool's
 * usual answer.
 *
 * `read_file`, `list_files`, `file_stat` and `grep` read. `write_file` and
 * `edit_file` write, and `delete_file` removes where the kind allows it, on
 * the default branch only. Every other tool refuses a node address with one
 * sentence: a node is not moved, copied or uploaded.
 */
import {
  NODE_ADDRESS_ROOT,
  nodeAddress,
  parseNodeAddress,
  type AddressableKind,
  type AddressableKinds,
  type NodeAddress,
  type NodeCaller,
} from '../nodes/index.js';
import { ToolError, type ToolContext } from '../tool-helpers/index.js';
import { sliceContent } from './content-slice.js';
import { notFound } from './not-found.js';

/** The tool inputs that carry a path (the ones `tool-space-paths.ts` translates). */
const PATH_INPUTS = ['path', 'src', 'dest', 'destination'] as const;

/** At most this many matching lines from one `grep` over nodes. */
const GREP_MAX_MATCHES = 500;
/** A matching line is cut to this many characters, as `grep` cuts a file's. */
const GREP_LINE_CHARS = 300;

export interface NodeAddressToolsDeps {
  kinds: AddressableKinds;
  kbDirName: string;
  defaultBranch: () => string;
  /** Asked before a node is read: the deployment's read hook, as for a file. */
  beforeRead(ctx: ToolContext, branch: string, path: string): Promise<void>;
  /** Asked before a node is written: the deployment's write hook and the run's write policy, as for a file. */
  beforeWrite(ctx: ToolContext, branch: string, path: string): Promise<void>;
  /** `write_file`'s `mode` argument, read as the tool reads it. */
  modeOf(args: Record<string, unknown>): 'create' | 'overwrite' | 'update';
  /** `write_file`'s mode gate, as the tool applies it to a file. */
  decideWrite(mode: 'create' | 'overwrite' | 'update', path: string, exists: boolean): 'created' | 'replaced' | 'updated';
}

export interface NodeAddressTools {
  /**
   * The answer of `tool` for a call that names a node address, or undefined
   * when the call names none and the tool's own handler answers. `args` are
   * the tool's arguments with their paths normalised: each starts with
   * `kbDirName`.
   */
  answer(tool: string, args: Record<string, unknown>, ctx: ToolContext): Promise<unknown> | undefined;
  /**
   * A listing of the repository root on the default branch, with the `Nodes`
   * folder added for a caller who may read any kind of node.
   */
  withNodesRoot<T>(result: T, args: Record<string, unknown>, ctx: ToolContext): Promise<T>;
}

export function createNodeAddressTools(deps: NodeAddressToolsDeps): NodeAddressTools {
  const { kinds, kbDirName } = deps;

  /** What `value` names under `Nodes`, or null when it is no node address. */
  const addressOf = (value: unknown): NodeAddress | null => {
    if (typeof value !== 'string' || !value.startsWith(`${kbDirName}/`)) return null;
    return parseNodeAddress(value.slice(kbDirName.length + 1));
  };

  const pathOf = (kind: string, id?: string): string =>
    `${kbDirName}/${id === undefined ? `${NODE_ADDRESS_ROOT}/${kind}` : nodeAddress(kind, id)}`;

  /** The kind a caller may read, or the not-found answer: a kind they may not read is not said to exist. */
  const readableKind = async (name: string, caller: NodeCaller, path: string): Promise<AddressableKind> => {
    const kind = kinds.get(name);
    if (!kind || !(await kind.mayRead(caller))) throw notFound(path);
    return kind;
  };

  const notAFile = (path: string): ToolError =>
    new ToolError(
      `"${path}" is a node outside a space, not a file of a branch. Read it with read_file, list_files, file_stat or grep, ` +
        'and change it with write_file or edit_file.',
      400,
      { code: 'node_address', path },
    );

  /** A write is made on the default branch: a node has no copy on a draft. */
  const assertDefaultBranch = (kind: AddressableKind, branch: unknown, path: string): void => {
    const defaultBranch = deps.defaultBranch();
    if (branch === defaultBranch) return;
    throw new ToolError(
      `${kind.plural} are not part of a draft. They are the same on every branch, and a change applies at once. ` +
        `Write "${path}" with branch "${defaultBranch}".`,
      400,
      { code: 'node_not_on_draft', path, branch: defaultBranch },
    );
  };

  const listRoot = async (caller: NodeCaller): Promise<Array<{ name: string; type: 'directory'; canWrite: boolean }>> => {
    const entries = [];
    for (const kind of kinds.all()) {
      if (!(await kind.mayRead(caller))) continue;
      entries.push({ name: kind.kind, type: 'directory' as const, canWrite: await kind.mayWrite(caller) });
    }
    return entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  };

  const list = async (args: Record<string, unknown>, at: NodeAddress, caller: NodeCaller): Promise<unknown> => {
    const path = args.path as string;
    if (at.level === 'root') {
      const entries = await listRoot(caller);
      if (entries.length === 0) throw notFound(path, 'Nothing to list');
      return { path, entries };
    }
    if (at.level === 'node') throw notFound(path, 'Nothing to list');
    const kind = await readableKind(at.kind, caller, path);
    const canWrite = await kind.mayWrite(caller);
    const nodes = await kind.list(caller);
    return { path, entries: nodes.map((node) => ({ name: node.id, type: 'file', size: node.size, canWrite })) };
  };

  const read = async (args: Record<string, unknown>, at: NodeAddress, ctx: ToolContext, caller: NodeCaller): Promise<unknown> => {
    const path = args.path as string;
    if (at.level !== 'node') throw new ToolError(`"${path}" is a folder. List it with list_files.`, 400, { code: 'is_directory', path });
    const kind = await readableKind(at.kind, caller, path);
    await deps.beforeRead(ctx, args.branch as string, path);
    const content = await kind.read(at.id, caller);
    if (content === null) throw notFound(path);
    const offset = typeof args.offset === 'number' ? args.offset : undefined;
    const limit = typeof args.limit === 'number' ? args.limit : undefined;
    return { path, content: sliceContent(content, offset, limit), canWrite: await kind.mayWrite(caller) };
  };

  const stat = async (args: Record<string, unknown>, at: NodeAddress, caller: NodeCaller): Promise<unknown> => {
    const path = args.path as string;
    const folder = (name: string, write: boolean) => ({
      name,
      type: 'directory',
      managed: true,
      movable: false,
      deletable: false,
      access: { read: true, write, download: false, owner: false },
    });
    if (at.level === 'root') {
      if ((await listRoot(caller)).length === 0) throw notFound(path);
      return folder(NODE_ADDRESS_ROOT, false);
    }
    const kind = await readableKind(at.kind, caller, path);
    const write = await kind.mayWrite(caller);
    if (at.level === 'kind') return folder(kind.kind, write);
    const content = await kind.read(at.id, caller);
    if (content === null) throw notFound(path);
    return {
      name: at.id,
      type: 'file',
      size: Buffer.byteLength(content, 'utf-8'),
      contentMode: 'text',
      textEditable: true,
      managed: true,
      movable: false,
      deletable: write && kind.remove !== undefined,
      access: { read: true, write, download: false, owner: false },
    };
  };

  const grep = async (args: Record<string, unknown>, at: NodeAddress, caller: NodeCaller): Promise<unknown> => {
    const path = args.path as string;
    let pattern: RegExp;
    try {
      pattern = new RegExp(String(args.pattern), args.ignore_case === true ? 'i' : '');
    } catch (err) {
      throw new ToolError(`The pattern is not a regular expression: ${err instanceof Error ? err.message : String(err)}`, 400);
    }
    const searched: AddressableKind[] = [];
    if (at.level === 'root') {
      for (const kind of kinds.all()) if (await kind.mayRead(caller)) searched.push(kind);
      if (searched.length === 0) throw notFound(path, 'Nothing to search');
    } else {
      searched.push(await readableKind(at.kind, caller, path));
    }
    const matches: Array<{ path: string; line: number; text: string }> = [];
    let truncated = false;
    search: for (const kind of searched) {
      const ids = at.level === 'node' ? [at.id] : (await kind.list(caller)).map((node) => node.id);
      for (const id of ids) {
        const content = await kind.read(id, caller);
        if (content === null) {
          if (at.level === 'node') throw notFound(path, 'Nothing to search');
          continue;
        }
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (!pattern.test(lines[i])) continue;
          if (matches.length === GREP_MAX_MATCHES) {
            truncated = true;
            break search;
          }
          matches.push({ path: pathOf(kind.kind, id), line: i + 1, text: lines[i].slice(0, GREP_LINE_CHARS) });
        }
      }
    }
    return { matches, truncated };
  };

  /** The kind of a write's target, for a caller who may write it. */
  const writableKind = async (
    args: Record<string, unknown>,
    at: NodeAddress,
    caller: NodeCaller,
  ): Promise<{ kind: AddressableKind; id: string; path: string }> => {
    const path = args.path as string;
    if (at.level !== 'node') throw notAFile(path);
    const kind = await readableKind(at.kind, caller, path);
    assertDefaultBranch(kind, args.branch, path);
    if (!(await kind.mayWrite(caller))) {
      throw new ToolError(`Only an Admin can change ${kind.plural.toLowerCase()}. Ask an Admin.`, 403, { code: 'admin_required', path });
    }
    return { kind, id: at.id, path };
  };

  const write = async (args: Record<string, unknown>, at: NodeAddress, ctx: ToolContext, caller: NodeCaller): Promise<unknown> => {
    const { kind, id, path } = await writableKind(args, at, caller);
    if (typeof args.content !== 'string') throw new ToolError('`content` must be text.', 400);
    const outcome = deps.decideWrite(deps.modeOf(args), path, (await kind.read(id, caller)) !== null);
    await deps.beforeWrite(ctx, args.branch as string, path);
    const written = await kind.write(id, args.content, caller);
    return { path: pathOf(kind.kind, written.id), bytes: Buffer.byteLength(args.content, 'utf-8'), outcome };
  };

  const edit = async (args: Record<string, unknown>, at: NodeAddress, ctx: ToolContext, caller: NodeCaller): Promise<unknown> => {
    const { kind, id, path } = await writableKind(args, at, caller);
    await deps.beforeRead(ctx, args.branch as string, path);
    const current = await kind.read(id, caller);
    if (current === null) throw notFound(path);
    const oldStr = String(args.old_string ?? '');
    const newStr = String(args.new_string ?? '');
    // `split`/`join`, as `edit_file` edits a file: `String.replace` would read `$&` in `new_string` as a pattern.
    const pieces = oldStr ? current.split(oldStr) : [current];
    const count = pieces.length - 1;
    if (count === 0) throw new ToolError('old_string not found in the file.', 400);
    if (count > 1 && args.replace_all !== true) {
      throw new ToolError(`old_string appears ${count} times — add more context to make it unique, or set replace_all.`, 400);
    }
    await deps.beforeWrite(ctx, args.branch as string, path);
    await kind.write(id, pieces.join(newStr), caller);
    return { path, replaced: count };
  };

  const remove = async (args: Record<string, unknown>, at: NodeAddress, ctx: ToolContext, caller: NodeCaller): Promise<unknown> => {
    const { kind, id, path } = await writableKind(args, at, caller);
    if (!kind.remove) {
      throw new ToolError(`${kind.plural} cannot be deleted.`, 400, { code: 'node_not_deletable', path });
    }
    await deps.beforeWrite(ctx, args.branch as string, path);
    await kind.remove(id, caller);
    return { path, deleted: true };
  };

  return {
    answer(tool, args, ctx) {
      const named: Array<{ value: string; at: NodeAddress }> = [];
      const note = (value: unknown): void => {
        const at = addressOf(value);
        if (at !== null) named.push({ value: value as string, at });
      };
      for (const key of PATH_INPUTS) note(args[key]);
      if (Array.isArray(args.files)) {
        for (const file of args.files) note(file && typeof file === 'object' ? (file as { path?: unknown }).path : undefined);
      }
      if (named.length === 0) return undefined;
      const caller: NodeCaller = { user: ctx.user };
      const at = addressOf(args.path);
      return (async () => {
        if (at !== null) {
          if (tool === 'list_files') return list(args, at, caller);
          if (tool === 'read_file') return read(args, at, ctx, caller);
          if (tool === 'file_stat') return stat(args, at, caller);
          if (tool === 'grep') return grep(args, at, caller);
          if (tool === 'write_file') return write(args, at, ctx, caller);
          if (tool === 'edit_file') return edit(args, at, ctx, caller);
          if (tool === 'delete_file') return remove(args, at, ctx, caller);
        }
        throw notAFile(named[0].value);
      })();
    },

    async withNodesRoot(result, args, ctx) {
      const listing = result as { entries?: Array<{ name: string }> } | null;
      if (!listing || !Array.isArray(listing.entries)) return result;
      if (args.path !== kbDirName || args.branch !== deps.defaultBranch()) return result;
      if (listing.entries.some((entry) => entry.name === NODE_ADDRESS_ROOT)) return result;
      if ((await listRoot({ user: ctx.user })).length === 0) return result;
      return { ...listing, entries: [...listing.entries, { name: NODE_ADDRESS_ROOT, type: 'directory', canWrite: false }] } as typeof result;
    },
  };
}
