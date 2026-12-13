import { setFrontmatterField } from '@bevel-software/platform-shared';
import { extractFrontmatterId } from '../../shared/frontmatter-id.js';
import { logger } from '../../shared/logging.js';

const log = logger('id-repair');

/** A Markdown file whose `id` another node already has. */
export interface TakenId {
  readonly spaceId: string;
  /** The file's path inside the space. */
  readonly path: string;
  /** The id the file declares. */
  readonly id: string;
}

export interface IdRepairDeps {
  /** Whether a node already has this id. */
  taken(id: string): Promise<boolean>;
  /** The file's text on its space's default branch; null when it is gone. */
  read(spaceId: string, path: string): Promise<string | null>;
  /** Write the file on its space's default branch and commit it, as the platform. */
  write(spaceId: string, path: string, text: string): Promise<void>;
}

/** Past this many numbers a clash is left as it is and said in the log. */
const MAX_SUFFIX = 1000;

/**
 * Repairs an id two Markdown files declare: the file that had it first
 * keeps it, and the later one gets the id with the next free number added
 * at its end (`fix-login` becomes `fix-login2`), written into its
 * frontmatter. An id is unique in the whole deployment.
 *
 * The projection finds the clash (a later file cannot take an id a node
 * already has) and keeps the file without it; this writes the repaired id,
 * and the next projection reads it like any other.
 */
export class IdRepair {
  constructor(private readonly deps: IdRepairDeps) {}

  async repair(clashes: readonly TakenId[]): Promise<void> {
    for (const clash of clashes) {
      try {
        await this.repairOne(clash);
      } catch (err) {
        log.warn(`the id "${clash.id}" of ${clash.path} could not be repaired; it is tried again at the next read:`, { err });
      }
    }
  }

  private async repairOne(clash: TakenId): Promise<void> {
    const text = await this.deps.read(clash.spaceId, clash.path);
    // Changed or gone since: the next projection judges it again.
    if (text === null || extractFrontmatterId(text) !== clash.id) return;
    for (let n = 2; n <= MAX_SUFFIX; n++) {
      const candidate = `${clash.id}${n}`;
      if (await this.deps.taken(candidate)) continue;
      await this.deps.write(clash.spaceId, clash.path, setFrontmatterField(text, 'id', candidate));
      log.info(`${clash.path}: the id "${clash.id}" was taken, so it is now "${candidate}"`);
      return;
    }
    log.warn(`${clash.path}: no free id was found for "${clash.id}" below the number ${MAX_SUFFIX}`);
  }
}
