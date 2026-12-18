/**
 * Brings the access rules a space's files carry into the database, once per
 * space: when the space has never been imported and its nodes are there.
 * After that, an `access.md` that arrives from the git host changes nothing.
 */
import { PLUGIN_MANIFEST_FILE } from '@bevel-software/platform-shared';
import { logger } from '../../shared/logging.js';
import type { IGitRunner } from '../../shared/git.contract.js';
import type { DbExecutor } from '../database/index.js';
import type { IAccessRules } from '../access-index/index.js';
import { isAccessMdPath } from '../access-model/index.js';
import type { INodeStore } from '../nodes/index.js';
import type { IRolesGroupsSource } from '../roles-groups/index.js';
import { importAccessRules, type ImportedFile } from './access-import.js';

const log = logger('access-import');

/** A space to bring in, as the importer needs it. */
export interface ImportedSpace {
  readonly id: string;
  readonly name: string;
  /** The folder of the repository that is the space; `''` is the whole repository. */
  readonly folder: string;
  readonly repositoryKey: string;
  /** The commit its nodes reflect; null before the first projection. */
  readonly nodesCommit: string | null;
  readonly accessImportedAt: Date | null;
}

export interface AccessImporterDeps {
  readonly rules: IAccessRules;
  readonly principals: IRolesGroupsSource;
  readonly nodes: Pick<INodeStore, 'listUnder'>;
  /** The live spaces that have a repository, as they are in the database now. */
  readonly spaces: () => Promise<ImportedSpace[]>;
  readonly markImported: (spaceId: string, tx?: DbExecutor) => Promise<void>;
  readonly git: IGitRunner;
  /** The folder of the repository with this key, on this machine. */
  readonly repositoryDir: (repositoryKey: string) => string;
  /** Say that the rules of these nodes changed. */
  readonly rulesChanged: (nodeIds: readonly string[]) => void;
  /** Say that a space was brought in: from now on its `access.md` files are the platform's to write. */
  readonly imported?: (space: ImportedSpace) => void;
  /**
   * The kinds of node that were kept in `roles.yaml` at the root of a
   * repository. Their nodes start readable by whoever that root's rules let
   * read, when the space's repository holds the file.
   */
  readonly kindsOfRolesFile: readonly string[];
}

/** The file roles and groups were kept in, at the root of a repository. */
const ROLES_FILE = 'roles.yaml';

/** Whether a file may carry rules: an `access.md`, a plugin's manifest, or a text that opens with a frontmatter block. */
function mayCarryRules(path: string, content: string): boolean {
  if (isAccessMdPath(path)) return true;
  if (path.slice(path.lastIndexOf('/') + 1) === PLUGIN_MANIFEST_FILE) return true;
  return content.startsWith('---');
}

export class AccessImporter {
  private running: Promise<void> | null = null;

  constructor(private readonly deps: AccessImporterDeps) {}

  /** Bring in every space that was never imported and has its nodes. One run at a time on this worker. */
  importPending(): Promise<void> {
    return (this.running ??= this.run().finally(() => {
      this.running = null;
    }));
  }

  private async run(): Promise<void> {
    for (const space of await this.deps.spaces()) {
      if (space.accessImportedAt !== null || space.nodesCommit === null) continue;
      try {
        await this.importSpace(space);
      } catch (err) {
        // The space stays unmarked, and is tried again after the next projection.
        log.warn(`the access rules of the space "${space.name}" could not be brought in:`, { err });
      }
    }
  }

  private async importSpace(space: ImportedSpace): Promise<void> {
    const files: ImportedFile[] = [];
    let unread = 0;
    for (let after: string | undefined; ; ) {
      const page = await this.deps.nodes.listUnder(space.id, '', { recursive: true, limit: 500, after });
      for (const node of page.nodes) {
        if (node.path === null) continue;
        if (node.content === null) {
          // A file too large to keep in the database. An `access.md` never is.
          if (isAccessMdPath(node.path)) unread += 1;
          continue;
        }
        if (mayCarryRules(node.path, node.content)) files.push({ path: node.path, text: node.content });
      }
      if (page.next === null) break;
      after = page.next;
    }
    if (unread > 0) throw new Error(`${unread} access.md file(s) could not be read`);
    const above = await this.rulesAbove(space);
    // The rules at the root of the repository: the space's own when it is the whole repository.
    const rootRules = space.folder === '' ? (files.find((file) => file.path === 'access.md')?.text ?? null) : above.root;
    const kindReaders =
      rootRules !== null && (await this.holdsAtRoot(space, ROLES_FILE)) ? { kinds: this.deps.kindsOfRolesFile, rootRules } : undefined;
    const outcome = await importAccessRules(
      this.deps.rules,
      await this.deps.principals.current(),
      { spaceId: space.id, files, above: above.texts, kindReaders },
      { userId: null },
      (tx) => this.deps.markImported(space.id, tx ?? undefined),
    );
    for (const line of outcome.skipped) log.warn(`${space.name}: ${line}`);
    log.info(`brought in ${outcome.rules} access rule(s) of the space "${space.name}"`);
    this.deps.rulesChanged(outcome.nodeIds);
    this.deps.imported?.(space);
  }

  /** The text of a file of the space's repository at the commit its nodes reflect, by its path from the root. Null when it is not there. */
  private fileAt(space: ImportedSpace, file: string): Promise<string | null> {
    return this.deps.git.run(this.deps.repositoryDir(space.repositoryKey), ['show', `${space.nodesCommit}:${file}`]).then(
      (result) => result.stdout,
      () => null,
    );
  }

  private async holdsAtRoot(space: ImportedSpace, file: string): Promise<boolean> {
    return space.nodesCommit !== null && (await this.fileAt(space, file)) !== null;
  }

  /** The `access.md` of each folder above the space's folder in its repository, farthest first, and the root's own. */
  private async rulesAbove(space: ImportedSpace): Promise<{ texts: string[]; root: string | null }> {
    if (space.folder === '' || space.nodesCommit === null) return { texts: [], root: null };
    const segments = space.folder.split('/');
    const texts: string[] = [];
    let root: string | null = null;
    for (let depth = 0; depth < segments.length; depth++) {
      const folder = segments.slice(0, depth).join('/');
      const text = await this.fileAt(space, folder === '' ? 'access.md' : `${folder}/access.md`);
      if (text === null) continue;
      texts.push(text);
      if (depth === 0) root = text;
    }
    return { texts, root };
  }
}
