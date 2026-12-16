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
 * has; a file without one is kept without one); this writes them, a commit
 * each, and the next projection reads them like any other.
 */
export class IdRepair {
  constructor(private readonly deps: IdRepairDeps) {}

  async repair(files: readonly TakenId[]): Promise<void> {
    // Ids handed out in this pass: the projection has not read them yet.
    const given = new Set<string>();
    for (const file of files) {
      try {
        await this.repairOne(file, given);
      } catch (err) {
        log.warn(`the id of ${file.path} could not be written; it is tried again at the next read:`, { err });
      }
    }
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
