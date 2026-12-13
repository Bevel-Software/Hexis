import type { ISignal, JobDeclaration, SignalTopic } from '../../contracts/state/index.js';
import { catFileBatchBytes } from '../../shared/cat-file-batch.js';
import type { IGitRunner } from '../../shared/git.contract.js';
import { logger } from '../../shared/logging.js';
import { FOLDER_KIND, KIND_NODE_KIND, SPACE_KIND, type IAccessRules, type StoredRule } from '../access-index/index.js';
import { filesAt, headOf } from '../node-projection/index.js';
import { accessFileText, ruleBlockOf, type RuleBlock } from './access-file-text.js';

const log = logger('access-mirror');

const ACCESS_FILE = 'access.md';

/** A burst of changes to the rules of one repository's spaces is written as one commit: this long is waited for more. */
export const ACCESS_MIRROR_EVERY_MS = 2_000;

/** A space whose rules are mirrored into its repository. */
export interface MirroredSpace {
  /** Also the id of the space's own node. */
  readonly id: string;
  readonly repositoryKey: string;
  /** The folder of the repository that is the space; `''` is the whole repository. */
  readonly folder: string;
  /** The repository's default branch, as git names it. */
  readonly gitBranch: string;
  /** Whether the rules its files carried have been brought into the database. Before that its files are left alone. */
  readonly imported: boolean;
}

/** What one write of one repository did. */
export interface MirrorOutcome {
  /** The files written, by their path in the repository. */
  readonly written: string[];
  readonly removed: string[];
}

export interface AccessMirrorDeps {
  readonly rules: Pick<IAccessRules, 'snapshot' | 'nodeById'>;
  /** The live spaces that have a repository, as they are in the database now. A space with none has no file. */
  readonly spaces: () => Promise<MirroredSpace[]>;
  /** The id of the folder node at a path of a space; null when there is none. */
  readonly folderId: (spaceId: string, path: string) => Promise<string | null>;
  readonly git: IGitRunner;
  /** The folder of the repository with this key, on this machine. */
  readonly repositoryDir: (repositoryKey: string) => string;
  /**
   * Write (text) or remove (null) these files of the repository's default
   * branch, by their path in the repository, as one commit of the platform.
   */
  readonly commit: (repositoryKey: string, files: ReadonlyMap<string, string | null>) => Promise<void>;
  /** The deployment's signal, so that the one server-worker that writes hears of a change made on another. */
  readonly signal?: ISignal;
}

/** Every repository. */
const ALL = '*';
const WANTED: SignalTopic<{ repositoryKey: string }> = { name: 'access-mirror-wanted' };

const join = (folder: string, rest: string): string => (folder === '' ? rest : rest === '' ? folder : `${folder}/${rest}`);
const dirOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * Writes the access rules of each space into its repository, as one
 * generated `access.md` per folder that has rules or directly holds a file
 * that has. The database is where the rules are; the files are a copy for
 * whoever reads the repository, and they carry each folder's id.
 *
 * A file is written on the default branch, where its folder is. A folder
 * that is not in the repository yet gets its file once it is. A file whose
 * folder has no rules left is removed, and so is an `access.md` anyone else
 * put in a space. A space whose own files have not been brought in yet is
 * left alone, so that the rules they state are read first.
 *
 * Any server-worker is told of a change; the one that holds the lease writes.
 * Writing twice writes nothing the second time.
 */
export class AccessMirror {
  /** What this worker was told to write. Every worker is told; the one that holds the job's lease writes. */
  private readonly wanted = new Set<string>([ALL]);
  private running: Promise<void> | null = null;

  constructor(private readonly deps: AccessMirrorDeps) {
    deps.signal?.on(WANTED, 'every-worker', ({ repositoryKey }, origin) => {
      if (!origin.local) this.wanted.add(repositoryKey);
    });
    // Announcements may have been missed: every repository is looked at.
    deps.signal?.onGap(() => this.wanted.add(ALL));
  }

  /** The rules of these nodes changed. */
  rulesChanged(nodeIds: readonly string[]): void {
    void this.repositoriesOf(nodeIds).then(
      (keys) => keys.forEach((key) => this.want(key)),
      () => this.want(ALL),
    );
  }

  /**
   * The nodes of this repository's spaces were read anew, or the rules its
   * files carried were brought in: folders may have moved, gone or come
   * back, and its files may be written now. Null: every repository.
   */
  repositoryRead(repositoryKey: string | null): void {
    this.want(repositoryKey ?? ALL);
  }

  private want(repositoryKey: string): void {
    this.wanted.add(repositoryKey);
    this.deps.signal?.publish(WANTED, { repositoryKey });
  }

  /** The repositories whose files these nodes' rules are written in. A node that is gone could have been in any. */
  private async repositoriesOf(nodeIds: readonly string[]): Promise<string[]> {
    const spaces = new Map((await this.deps.spaces()).map((space) => [space.id, space.repositoryKey]));
    const keys = new Set<string>();
    for (const id of nodeIds) {
      const node = await this.deps.rules.nodeById(id);
      if (!node) return [ALL];
      // The node of a kind (`Nodes/<Kind>`) is in no repository.
      if (node.kind === KIND_NODE_KIND) continue;
      const key = spaces.get(node.kind === SPACE_KIND ? node.id : (node.spaceId ?? ''));
      if (key !== undefined) keys.add(key);
    }
    return [...keys];
  }

  /** Write what is wanted. One run at a time on this worker; what is asked for during a run is written by the next. */
  writeWanted(signal?: AbortSignal): Promise<void> {
    return (this.running ??= this.drain(signal).finally(() => {
      this.running = null;
    }));
  }

  private async drain(signal?: AbortSignal): Promise<void> {
    if (this.wanted.size === 0) return;
    const all = this.wanted.has(ALL);
    const asked = [...this.wanted];
    this.wanted.clear();
    const keys = all ? [...new Set((await this.deps.spaces()).map((space) => space.repositoryKey))] : asked;
    for (const key of keys) {
      if (signal?.aborted) {
        // Not written: asked for again, for whoever writes next.
        this.wanted.add(all ? ALL : key);
        continue;
      }
      try {
        const done = await this.writeRepository(key);
        if (done.written.length + done.removed.length > 0) {
          log.info(`wrote ${done.written.length} and removed ${done.removed.length} access.md file(s) in the repository "${key}"`);
        }
      } catch (err) {
        log.warn(`the access.md files of the repository "${key}" could not be written; tried again at the next change:`, { err });
      }
    }
  }

  /** Make the `access.md` files of one repository's default branch what the rules say. Answers what it changed. */
  async writeRepository(repositoryKey: string): Promise<MirrorOutcome> {
    const nothing: MirrorOutcome = { written: [], removed: [] };
    const spaces = (await this.deps.spaces()).filter((space) => space.repositoryKey === repositoryKey);
    const mirrored = spaces.filter((space) => space.imported);
    if (mirrored.length === 0) return nothing;
    const dir = this.deps.repositoryDir(repositoryKey);
    const head = await headOf(this.deps.git, dir, mirrored[0]!.gitBranch);
    if (!head) return nothing;

    const tree = await filesAt(this.deps.git, dir, head, '');
    const folders = new Set<string>(['']);
    for (const file of tree) for (let at = file.path.indexOf('/'); at !== -1; at = file.path.indexOf('/', at + 1)) folders.add(file.path.slice(0, at));
    /** The space a path of the repository is in: the one with the longest folder that holds it. */
    const spaceOf = (path: string): MirroredSpace | null => {
      let found: MirroredSpace | null = null;
      for (const space of spaces) {
        const inside = space.folder === '' || path === space.folder || path.startsWith(`${space.folder}/`);
        if (inside && (found === null || space.folder.length > found.folder.length)) found = space;
      }
      return found;
    };

    const wanted = await this.filesOf(mirrored, folders);
    const there = tree.filter((file) => baseName(file.path) === ACCESS_FILE && spaceOf(file.path)?.imported === true);
    const texts = await this.textsOf(dir, there.map((file) => file.blobId));
    const changes = new Map<string, string | null>();
    there.forEach((file, i) => {
      const text = wanted.get(file.path);
      if (text === undefined) changes.set(file.path, null);
      else if (text !== texts[i]) changes.set(file.path, text);
    });
    const held = new Set(there.map((file) => file.path));
    for (const [path, text] of wanted) if (!held.has(path)) changes.set(path, text);
    if (changes.size === 0) return nothing;

    await this.deps.commit(repositoryKey, changes);
    const paths = [...changes.keys()].sort();
    return { written: paths.filter((path) => changes.get(path) !== null), removed: paths.filter((path) => changes.get(path) === null) };
  }

  /** The text of every `access.md` the rules call for, by its path in the repository, for folders the repository holds. */
  private async filesOf(spaces: readonly MirroredSpace[], folders: ReadonlySet<string>): Promise<Map<string, string>> {
    const byId = new Map(spaces.map((space) => [space.id, space]));
    /** Per space and folder (by its path in the space): the folder's own rules, and its files' by name. */
    const perFolder = new Map<string, { space: MirroredSpace; path: string; id: string | null; own: StoredRule[]; files: Map<string, StoredRule[]> }>();
    const at = (space: MirroredSpace, path: string) => {
      const key = `${space.id}\n${path}`;
      let folder = perFolder.get(key);
      if (!folder) {
        folder = { space, path, id: path === '' ? space.id : null, own: [], files: new Map() };
        perFolder.set(key, folder);
      }
      return folder;
    };
    for (const rule of (await this.deps.rules.snapshot()).rules) {
      const node = rule.node;
      if (node.kind === KIND_NODE_KIND) continue;
      if (node.kind === SPACE_KIND) {
        const space = byId.get(node.id);
        if (space) at(space, '').own.push(rule);
        continue;
      }
      const space = node.spaceId === null ? undefined : byId.get(node.spaceId);
      if (!space || node.path === null) continue;
      if (node.kind === FOLDER_KIND) {
        const folder = at(space, node.path);
        folder.id = node.id;
        folder.own.push(rule);
        continue;
      }
      const files = at(space, dirOf(node.path)).files;
      files.set(node.name, [...(files.get(node.name) ?? []), rule]);
    }

    const out = new Map<string, string>();
    for (const folder of perFolder.values()) {
      const inRepository = join(folder.space.folder, folder.path);
      // A folder the default branch does not hold yet (reserved for what is about to be put in it) has no file until it does.
      if (!folders.has(inRepository)) continue;
      const id = folder.id ?? (await this.deps.folderId(folder.space.id, folder.path));
      if (id === null) continue;
      const files = new Map<string, RuleBlock>([...folder.files].map(([name, rules]) => [name, ruleBlockOf(rules)]));
      out.set(join(inRepository, ACCESS_FILE), accessFileText(id, ruleBlockOf(folder.own), files));
    }
    return out;
  }

  private async textsOf(dir: string, blobIds: readonly string[]): Promise<Array<string | null>> {
    if (blobIds.length === 0) return [];
    const answers = await catFileBatchBytes(this.deps.git, dir, [...blobIds]);
    return answers.map((answer) => (answer.kind === 'blob' ? answer.bytes.toString('utf-8') : null));
  }

  /** The job this declares: what is wanted is written by one server-worker, a burst at a time. */
  jobs(): JobDeclaration[] {
    return [
      {
        name: 'access-mirror',
        runs: 'once',
        everyMs: ACCESS_MIRROR_EVERY_MS,
        firstAfterMs: ACCESS_MIRROR_EVERY_MS,
        run: (signal) => this.writeWanted(signal),
      },
    ];
  }
}
