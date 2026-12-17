import { setFrontmatterField } from '@bevel-software/platform-shared';
import { extractFrontmatterId } from '../../shared/frontmatter-id.js';
import { logger } from '../../shared/logging.js';

const log = logger('id-repair');

/** A Markdown file whose id is to be written: one another node already has, or none at all. */
export interface TakenId {
  readonly spaceId: string;
  /** The file's path inside the space. */
  readonly path: string;
  /**
   * The id the file declares. For a file with none: the id its node had
   * last, else the id formed from its name.
   */
  readonly id: string;
  /** The file has no id yet: it gets `id` itself when that is free. */
  readonly missing?: true;
}

export interface IdRepairDeps {
  /**
   * Whether another node has this id. The node of the file itself does not
   * count: an id it had before is its own to get back.
   */
  taken(id: string, file: { readonly spaceId: string; readonly path: string }): Promise<boolean>;
  /** The file's text on its space's default branch; null when it is gone. */
  read(spaceId: string, path: string): Promise<string | null>;
  /** Write the file on its space's default branch, as the platform. Git follows. */
  write(spaceId: string, path: string, text: string): Promise<void>;
  /**
   * Make what `make` reads and writes one change to the space, and one commit:
   * all of it or, when `make` throws, none. `paths` are the files it is about.
   */
  together(spaceId: string, paths: readonly string[], make: () => Promise<void>): Promise<void>;
}

/**
 * `id` in the grammar a file's id is read back with (`extractFrontmatterId`):
 * accents go with their letters kept, and every other run of characters
 * becomes a hyphen. A name with no letter or digit left is a `page`.
 */
function readableId(id: string): string {
  const kept = id
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return kept === '' ? 'page' : kept;
}

/** Past this many numbers a clash is left as it is and said in the log. */
const MAX_SUFFIX = 1000;

/** How many files get their id in one change: other changes to the repository wait while it is made. */
const FILES_PER_CHANGE = 200;

/**
 * Writes the ids Markdown files carry (D78, D79, D81, D87). An id is unique
 * in the whole deployment.
 *
 * Two files that declare one id: the file that had it first keeps it, and
 * the later one gets the id with the next free number added at its end
 * (`fix-login` becomes `fix-login2`), written into its frontmatter. A file
 * with no id gets one formed from its name, with a number when that is taken.
 *
 * The projection finds both (a later file cannot take an id a node already
 * has; a file without one is kept without one); this writes them, and the
 * next projection reads them like any other.
 *
 * The files of one space are written as one change, so one commit and one
 * push: a first start can find hundreds, and whoever makes a draft waits for
 * every commit that is due. When that change fails, each of its files is
 * tried on its own, so one that cannot be written keeps no other waiting.
 */
export class IdRepair {
  constructor(private readonly deps: IdRepairDeps) {}

  async repair(files: readonly TakenId[]): Promise<void> {
    // Ids handed out in this pass: the projection has not read them yet.
    const given = new Set<string>();
    const bySpace = new Map<string, TakenId[]>();
    for (const file of files) {
      const ofSpace = bySpace.get(file.spaceId);
      if (ofSpace) ofSpace.push(file);
      else bySpace.set(file.spaceId, [file]);
    }
    for (const ofSpace of bySpace.values()) {
      for (let at = 0; at < ofSpace.length; at += FILES_PER_CHANGE) {
        const group = ofSpace.slice(at, at + FILES_PER_CHANGE);
        try {
          await this.repairTogether(group, given);
        } catch (err) {
          if (group.length === 1) {
            this.notWritten(group[0]!, err);
            continue;
          }
          log.warn(`the ids of ${group.length} files could not be written as one change; each is tried on its own:`, { err });
          for (const file of group) await this.repairTogether([file], given).catch((alone: unknown) => this.notWritten(file, alone));
        }
      }
    }
  }

  private notWritten(file: TakenId, err: unknown): void {
    log.warn(`the id of ${file.path} could not be written; it is tried again at the next read:`, { err });
  }

  /** The files of one space, as one change. The ids count as given only once it is made. */
  private async repairTogether(files: readonly TakenId[], given: Set<string>): Promise<void> {
    const now = new Set(given);
    await this.deps.together(files[0]!.spaceId, files.map((file) => file.path), async () => {
      for (const file of files) await this.repairOne(file, now);
    });
    for (const id of now) given.add(id);
  }

  private async repairOne(file: TakenId, given: Set<string>): Promise<void> {
    const text = await this.deps.read(file.spaceId, file.path);
    // Changed or gone since: the next projection judges it again.
    if (text === null || extractFrontmatterId(text) !== (file.missing ? null : file.id)) return;
    const base = readableId(file.id);
    for (let n = file.missing ? 1 : 2; n <= MAX_SUFFIX; n++) {
      const candidate = n === 1 ? base : `${base}${n}`;
      if (given.has(candidate) || (await this.deps.taken(candidate, file))) continue;
      given.add(candidate);
      await this.deps.write(file.spaceId, file.path, setFrontmatterField(text, 'id', candidate));
      log.info(file.missing ? `${file.path}: given the id "${candidate}"` : `${file.path}: the id "${file.id}" was taken, so it is now "${candidate}"`);
      return;
    }
    log.warn(`${file.path}: no free id was found for "${file.id}" below the number ${MAX_SUFFIX}`);
  }
}
