import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import type { ISkillService, PersonalSkill } from '../../skills/index.js';
import type { KbContext } from '../../../shared/kb-context.js';
import type { PluginLinkIndex } from '../plugin-links.js';
import type { PluginSource } from '../discovery/plugin-source.js';
import { discoverInSpaces, type SpacePlugins } from '../discovery/space-plugins.js';
import type { ReleasedPlaces, StoreTreeFiles } from '../../spaces/index.js';
import type { ITreeWalker } from '../../../shared/fs.contract.js';
import { compileMarketplace, type CatalogueFiles, type VirtualTree } from './compile-marketplace.js';

/** What reads a person's own skills, by their address. */
export interface PersonalSkillsReader {
  of(userEmail: string): Promise<PersonalSkill[]>;
}

/** Whose view of the knowledge base to compile. */
export type CompileAudience = { userEmail: string } | { everyone: true };

/**
 * The compiler wired to the live deployment: the default-branch checkout,
 * the released catalog, the link index, and the access resolver as the read
 * verdict. Every sink — the per-user git endpoint, a public mirror, a local
 * export — asks this for a tree and writes it somewhere.
 *
 * Two audiences: a PERSON (their `canRead` per skill, exactly the catalog's
 * filter) or EVERYONE (only what `read: everyone` reaches cleanly — the
 * public subset a shared mirror may carry). Nothing in between: an audience
 * that is "these three people" would need a union of verdicts nobody has
 * asked for yet.
 */
export class MarketplaceCompilerService {
  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly accessControl: IAccessControl,
    private readonly skillService: ISkillService,
    private readonly links: PluginLinkIndex,
    private readonly kb: KbContext,
    private readonly marketplace: {
      name: string;
      owner: string;
      description?: string;
      /** The hosted MCP endpoint to ship in the skills plugin (URL only). */
      knowledgeBaseMcp?: { name: string; url: string };
    },
    private readonly source: PluginSource,
    private readonly disk: ITreeWalker,
    /** The commit a branch reference's branch is at, in its own repository; null when it has none. */
    private readonly headOf: (branch: string) => Promise<string | null>,
  ) {}

  /** Where a catalogue path is judged, and which spaces hold plugins. Until told: none. */
  private places: Pick<ReleasedPlaces, 'ask' | 'judge' | 'skillsSpaces'> = {
    ask: async (_path, _question, otherwise) => otherwise,
    judge: async () => new Map(),
    skillsSpaces: () => [],
  };

  /** Say where the Skills & Tools spaces are. The spaces are built after this service. */
  setSpaces(places: Pick<ReleasedPlaces, 'ask' | 'judge' | 'skillsSpaces'>): void {
    this.places = places;
  }

  /** A person's own skills, in their personal Skills & Tools space. Until told: none. */
  private personal: PersonalSkillsReader | null = null;

  /** Attach the reader of a person's own skills, which no repository holds. */
  setPersonal(personal: PersonalSkillsReader): void {
    this.personal = personal;
  }

  /**
   * The audience's own skills; none for everyone. Throws when they cannot be
   * read: a tree without them would take them away from the person's agents
   * until the next fetch, where a refused fetch leaves what they have.
   */
  private async ownSkills(audience: CompileAudience | undefined): Promise<PersonalSkill[]> {
    if (!this.personal || !audience || !('userEmail' in audience)) return [];
    return this.personal.of(audience.userEmail);
  }

  /**
   * What the next compile would read: the head of the default branch of
   * every repository that holds a Skills & Tools space. One repository
   * answers its commit; several answer one digest of them all. Throws when a
   * head cannot be told: the repo service keys freshness on this value, and
   * a stable placeholder would make every later compile look unnecessary —
   * source changes and access revocations would never reach that caller
   * again.
   */
  async sourceCommit(audience?: CompileAudience): Promise<string> {
    const branches = [...new Set(this.places.skillsSpaces().map((space) => space.branch))].sort();
    const heads: string[] = [];
    for (const branch of branches) {
      const head = await this.headOf(branch);
      // SHA-1 or SHA-256 object format: any hex object id is a commit.
      if (!head || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) throw new Error(`could not read the commit of "${branch}"`);
      heads.push(`${branch}=${head}`);
    }
    // A person's own skills are in no repository: what they hold is part of
    // what that person's compile reads, so a change to them is a new source.
    const own = await this.ownSkills(audience);
    if (own.length > 0) {
      const digest = createHash('sha256');
      for (const skill of own) {
        digest.update(`${skill.summary.path}\0${skill.raw}\0`);
        for (const file of skill.files) digest.update(`${file}\0${skill.read(file.slice(skill.summary.path.length + 1)) ?? ''}\0`);
      }
      heads.push(`personal=${digest.digest('hex')}`);
    }
    if (heads.length === 1) return heads[0]!.slice(heads[0]!.indexOf('=') + 1);
    return createHash('sha256').update(heads.join('\n')).digest('hex');
  }

  async compileFor(
    audience: CompileAudience,
    /** The commit to stamp the tree with, when the caller already read it (the freshness check does). */
    knownCommit?: string,
  ): Promise<VirtualTree & { sourceCommit: string }> {
    // Strictness about the commit belongs to the FRESHNESS check (the repo
    // service calls `sourceCommit()` itself and refuses to serve without
    // one). A compile it cannot describe still yields a correct tree; only
    // its README and bundle version lose the sha.
    const sourceCommit = knownCommit ?? (await this.sourceCommit(audience).catch(() => 'unknown'));
    // The tree is stamped with that value, so every input must be read NOW —
    // not from a catalog scanned before the commit landed. The skill catalog
    // and the link index are TTL caches that nothing drops on an ordinary
    // write, and a tree compiled from a stale catalog under a fresh stamp
    // would be "current" until the NEXT commit. Compiles run once per moved
    // commit per caller, so the rescan is cheap where it matters.
    this.skillService.invalidate();
    this.links.invalidate();
    const released = await this.skillService.listSkills(undefined);
    // The person's own skills ride in their tree as skills in no plugin. A
    // released skill keeps its name over a personal one, as in the catalogue.
    const releasedNames = new Set(released.map((s) => s.name));
    const own = (await this.ownSkills(audience)).filter((skill) => !releasedNames.has(skill.summary.name));
    const ownByPath = new Map(own.map((skill) => [skill.summary.path, skill]));
    const ownSkillOf = (listed: string): { skill: PersonalSkill; rest: string } | null => {
      for (const [root, skill] of ownByPath) {
        if (listed === root) return { skill, rest: '' };
        if (listed.startsWith(`${root}/`)) return { skill, rest: listed.slice(root.length + 1) };
      }
      return null;
    };
    const skills = [...released, ...own.map((skill) => skill.summary)];
    const membership = await this.links.membership();
    const { found } = await discoverInSpaces({ source: this.source, workspace: this.workspaceService, places: this.places });
    // Every path the compile sees is a catalogue path: the files are read
    // through the space that holds them, whichever repository that is.
    const plugins = found.flatMap(({ space, discovery }) =>
      discovery.plugins.map((p) => ({
        ...p,
        folder: space.outward(p.folder),
        manifestPath: space.outward(p.manifestPath),
        mcpServersPath: p.mcpServersPath === null ? null : space.outward(p.mcpServersPath),
      })),
    );
    const discoveryWarnings = found.flatMap((f) => f.discovery.warnings);
    const sharedReadable = await this.readPredicate(audience, released.map((s) => `${s.path}/SKILL.md`));
    const sharedFiles = this.filesOf(found);
    const tree = await compileMarketplace({
      // A personal skill's files are its owner's nodes: read from there, and always theirs to read.
      files: {
        walk: async (folder, skip) => {
          const mine = ownSkillOf(folder);
          if (!mine) return sharedFiles.walk(folder, skip);
          const below = mine.rest === '' ? '' : `${mine.rest}/`;
          // Only files kept as text: a file that is not text has its bytes in no node to read, and listing it would fail the whole compile.
          const bundled = mine.skill.files.map((file) => file.slice(mine.skill.summary.path.length + 1)).filter((rel) => mine.skill.read(rel) !== null);
          const all = ['SKILL.md', ...bundled];
          return all.filter((rel) => rel.startsWith(below)).map((rel) => rel.slice(below.length)).filter((rel) => !skip(rel.slice(rel.lastIndexOf('/') + 1)));
        },
        read: async (file) => {
          const mine = ownSkillOf(file);
          if (!mine) return sharedFiles.read(file);
          const text = mine.rest === 'SKILL.md' ? mine.skill.raw : mine.skill.read(mine.rest);
          if (text === null) throw new Error(`"${file}" is not a file of this skill`);
          return Buffer.from(text, 'utf-8');
        },
      },
      skills,
      plugins,
      membership,
      readable: async (repoPath) => (ownSkillOf(repoPath) ? true : sharedReadable(repoPath)),
      options: { ...this.marketplace, sourceCommit },
    });
    // Discovery's warnings ride with the compile's: a plugin left out for a
    // malformed manifest or an unresolved MCP profile is otherwise an
    // omission nobody can diagnose from the tree alone.
    return { ...tree, warnings: [...discoveryWarnings, ...tree.warnings], sourceCommit };
  }

  // --- internal --------------------------------------------------------------

  /** The files of the opened spaces, by catalogue path. A path no space holds has none. */
  private filesOf(found: readonly SpacePlugins[]): CatalogueFiles {
    const locate = (listed: string): { abs: string; store: StoreTreeFiles | null } => {
      let best: { space: SpacePlugins; root: string } | null = null;
      for (const f of found) {
        const root = f.space.outward(f.space.space.folder);
        const holds = listed === root || listed.startsWith(`${root}/`);
        if (holds && (best === null || root.length > best.root.length)) best = { space: f, root };
      }
      if (!best) throw new Error(`"${listed}" is in no space`);
      const rest = listed === best.root ? '' : listed.slice(best.root.length + 1);
      const repoPath = [best.space.space.space.folder, rest].filter(Boolean).join('/');
      return { abs: path.join(best.space.tree.repoDir, ...repoPath.split('/')), store: best.space.tree.store };
    };
    return {
      walk: async (folder, skip) => {
        const { abs, store } = locate(folder);
        return (store ?? this.disk).walkFiles(abs, (name) => !skip(name));
      },
      read: async (file) => {
        const { abs, store } = locate(file);
        return store ? store.readBytes(abs) : fs.readFile(abs);
      },
    };
  }

  /**
   * One batch verdict per compile for the skills, then a lookup; any other
   * path (a skill's other files, a plugin's manifest, the file its servers
   * come from, its folder's files) is asked once, on first use, and
   * remembered. Fail closed both ways: a skill path
   * the batch skipped is unreadable, and for the everyone audience a path is
   * public only when the resolver says `read: everyone` applies cleanly
   * (`restricted: false`).
   */
  private async readPredicate(
    audience: CompileAudience,
    docPaths: string[],
  ): Promise<(cataloguePath: string) => Promise<boolean>> {
    // Each path is judged in the repository that holds it.
    if ('userEmail' in audience) {
      const { userEmail } = audience;
      const verdicts = await this.places.judge(docPaths, (wsId, paths) => this.accessControl.canReadBatch(wsId, userEmail, paths));
      const batched = new Set(docPaths);
      const asked = new Map<string, boolean>();
      return async (p) => {
        if (batched.has(p)) return verdicts.get(p) === true;
        const hit = asked.get(p);
        if (hit !== undefined) return hit;
        const verdict = await this.places.ask(p, async (wsId, at) => (await this.accessControl.canRead(wsId, userEmail, at)) === true, false);
        asked.set(p, verdict);
        return verdict;
      };
    }
    const cache = new Map<string, boolean>();
    return async (p) => {
      const hit = cache.get(p);
      if (hit !== undefined) return hit;
      const verdict = await this.places.ask(p, async (wsId, at) => !(await this.accessControl.eligibleReaders(wsId, at)).restricted, false);
      cache.set(p, verdict);
      return verdict;
    };
  }
}
