import { resolveDeclaredId } from '../../shared/frontmatter-id.js';
import { databaseSpaceRef } from '../../shared/workspace-id.js';
import type { IAccessControl } from '../access/index.js';
import type { NodeRecord } from '../nodes/index.js';
import type { SpaceFiles } from '../space-files/index.js';
import type { SpaceView } from '../spaces/index.js';
import type { SkillSummary } from './skills.contract.js';
import { isSafeSkillName, parseSkillFrontmatter } from './skills.service.js';

/**
 * A person's own skills: those in their personal Skills & Tools space (D121).
 *
 * That space is kept in the database, not in a repository. So its skills are
 * no part of the released catalogue, which is one set for everyone, read
 * from the repositories. They are read here, for one person at a time, and
 * joined to what that person is answered: the skills of their own space, and
 * of the personal spaces others share with them.
 *
 * A skill is a folder of the space that holds a `SKILL.md`, at any depth, as
 * in every other space. What lies below it is the skill's own files, never a
 * skill of its own.
 */

/** One personal skill, as its owner is answered it. */
export interface PersonalSkill {
  /** `path` is the catalogue path: `<Space name>/<folder>`. */
  readonly summary: SkillSummary;
  /** The whole `SKILL.md`, as it is kept. */
  readonly raw: string;
  readonly body: string;
  readonly allowedTools?: string[];
  /** Catalogue paths of the bundled files. */
  readonly files: readonly string[];
  /** The text of a bundled file, by its path below the skill's folder; null when the skill has no such file. */
  read(file: string): string | null;
}

export interface PersonalSkillsDeps {
  /** The live spaces, as the directory holds them. */
  spaces(): readonly SpaceView[];
  files: Pick<SpaceFiles, 'filesBelow'>;
  /** The id of the account with this address; null when there is none. */
  userIdOf(email: string): Promise<string | null>;
  /** The rules of the spaces: an owner may share theirs, or a folder of it. */
  access: Pick<IAccessControl, 'readsWithin' | 'canReadBatch'>;
}

const SKILL_FILE = 'SKILL.md';

const folderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

export class PersonalSkills {
  constructor(private readonly deps: PersonalSkillsDeps) {}

  /**
   * The skills this person may read in the personal Skills & Tools spaces,
   * by name: those of their own, and those others share with them. A name
   * two of them claim is their own skill's, else the first space's by name.
   */
  async of(userEmail: string): Promise<PersonalSkill[]> {
    const candidates = this.deps.spaces().filter((space) => space.app === 'skills' && space.repositoryKey === null);
    if (candidates.length === 0) return [];
    const userId = await this.deps.userIdOf(userEmail);
    const own = (space: SpaceView): number => (userId !== null && space.ownerUserId === userId ? 0 : 1);
    const out: PersonalSkill[] = [];
    const taken = new Set<string>();
    for (const space of [...candidates].sort((a, b) => own(a) - own(b) || a.name.localeCompare(b.name))) {
      if (!(await this.deps.access.readsWithin(userEmail, space.id))) continue;
      out.push(...(await this.inSpace(space, userEmail, taken)));
    }
    return out.sort((a, b) => a.summary.name.localeCompare(b.summary.name));
  }

  private async inSpace(space: SpaceView, userEmail: string, taken: Set<string>): Promise<PersonalSkill[]> {
    const all = (await this.deps.files.filesBelow(space.id, '')).filter((node) => node.path !== null);
    const readable = await this.deps.access.canReadBatch(databaseSpaceRef(space.id), userEmail, all.map((node) => node.path!));
    const nodes = all.filter((node) => readable.get(node.path!) === true);
    // Shortest folder first: a `SKILL.md` below a skill's folder is that skill's file.
    const skillFolders = nodes
      .filter((node) => node.name === SKILL_FILE && node.path !== null)
      .map((node) => folderOf(node.path!))
      .sort((a, b) => a.length - b.length);
    const roots: string[] = [];
    for (const folder of skillFolders) {
      if (!roots.some((root) => root === '' || folder === root || folder.startsWith(`${root}/`))) roots.push(folder);
    }

    const out: PersonalSkill[] = [];
    for (const root of roots.sort()) {
      const inside = (node: NodeRecord): boolean => root === '' || node.path!.startsWith(`${root}/`);
      const below = (node: NodeRecord): string => (root === '' ? node.path! : node.path!.slice(root.length + 1));
      const own = nodes.filter((node) => node.path !== null && inside(node));
      const skillMd = own.find((node) => below(node) === SKILL_FILE);
      if (!skillMd || skillMd.content === null) continue;
      const parsed = parseSkillFrontmatter(skillMd.content);
      // A space that is itself one skill has no folder to be named after: the space names it.
      const folderName = root === '' ? space.name : root.slice(root.lastIndexOf('/') + 1);
      const declared = resolveDeclaredId(parsed.frontmatter, folderName);
      const name = isSafeSkillName(declared) ? declared : folderName;
      // One skill per name: the first by path keeps it, as in the released catalogue.
      if (!isSafeSkillName(name) || taken.has(name)) continue;
      taken.add(name);
      const listed = root === '' ? space.name : `${space.name}/${root}`;
      const bundled = own.filter((node) => node !== skillMd);
      const texts = new Map(bundled.map((node) => [below(node), node.content]));
      out.push({
        summary: { name, description: parsed.description, version: parsed.version, path: listed },
        raw: skillMd.content,
        body: parsed.body,
        allowedTools: parsed.allowedTools,
        files: bundled.map((node) => `${listed}/${below(node)}`).sort(),
        read: (file) => texts.get(file) ?? null,
      });
    }
    return out;
  }
}
