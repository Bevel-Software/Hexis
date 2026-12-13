import path from 'node:path';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import type { ISkillService } from '../../skills/index.js';
import type { KbContext } from '../../../shared/kb-context.js';
import type { PluginLinkIndex } from '../plugin-links.js';
import type { PluginSource } from '../discovery/plugin-source.js';
import { discoverInSpaces } from '../discovery/space-plugins.js';
import type { ReleasedPlaces } from '../../spaces/index.js';
import type { ITreeWalker } from '../../../shared/fs.contract.js';
import type { IGitRunner } from '../../../shared/git.contract.js';
import { compileMarketplace, type VirtualTree } from './compile-marketplace.js';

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
    /** How git is run — see `shared/git.contract.ts`. */
    private readonly gitRunner: IGitRunner,
  ) {}

  /** Where a catalogue path is kept, and which spaces hold plugins. Until told: none. */
  private places: Pick<ReleasedPlaces, 'of' | 'skillsSpaces'> = {
    of: () => {
      throw new Error('the spaces are not known yet');
    },
    skillsSpaces: () => [],
  };

  /** Say where the Skills & Tools spaces are. The spaces are built after this service. */
  setSpaces(places: Pick<ReleasedPlaces, 'of' | 'skillsSpaces'>): void {
    this.places = places;
  }

  private get kbDirName(): string {
    return this.kb.kbDirName;
  }

  /**
   * The default-branch commit the next compile would read. Throws when git
   * cannot say: the repo service keys freshness on this value, and a stable
   * placeholder would make every later compile look unnecessary — source
   * changes and access revocations would never reach that caller again.
   */
  async sourceCommit(): Promise<string> {
    const { kbRoot } = await this.checkout();
    const { stdout } = await this.gitRunner.run(kbRoot, ['rev-parse', 'HEAD']);
    const sha = stdout.trim();
    // SHA-1 or SHA-256 object format: any hex object id is a commit.
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
      throw new Error(`could not read the default branch's commit (${sha || 'empty'})`);
    }
    return sha;
  }

  async compileFor(
    audience: CompileAudience,
    /** The commit to stamp the tree with, when the caller already read it (the freshness check does). */
    knownCommit?: string,
  ): Promise<VirtualTree & { sourceCommit: string }> {
    const { wsId, kbRoot } = await this.checkout();
    // Strictness about the commit belongs to the FRESHNESS check (the repo
    // service calls `sourceCommit()` itself and refuses to serve without
    // one). A compile of a checkout git cannot describe still yields a
    // correct tree; only its README and bundle version lose the sha.
    const sourceCommit = knownCommit ?? (await this.sourceCommit().catch(() => 'unknown'));
    // The tree is stamped with the checkout's commit, so every input must be
    // read from that checkout NOW — not from a catalog scanned before the
    // commit landed. The skill catalog and the link index are TTL caches
    // that nothing drops on an ordinary write (an MCP `write_files` moves
    // HEAD and invalidates neither; the access model follows the commit's
    // paths itself), and the repo
    // service keys freshness on the stamped commit: a tree compiled from a
    // stale catalog under a fresh sha would be "current" until the NEXT
    // commit, with the caller's marketplace frozen on content the knowledge
    // base no longer has. Compiles run once per moved commit per caller, so
    // the rescan is cheap where it matters.
    this.skillService.invalidate();
    this.links.invalidate();
    // The marketplace is compiled from one checkout, at the commit stamped
    // on it. What the spaces of other repositories hold is not in that tree,
    // so it is not in the marketplace yet.
    const inCheckout = (path: string) => this.places.of(path).wsId === wsId;
    const skills = (await this.skillService.listSkills(undefined)).filter((s) => inCheckout(s.path));
    const membership = await this.links.membership();
    const { found } = await discoverInSpaces({ source: this.source, workspace: this.workspaceService, places: this.places });
    const plugins = found.filter((f) => f.tree.wsId === wsId).flatMap((f) => f.discovery.plugins);
    const discoveryWarnings = found.filter((f) => f.tree.wsId === wsId).flatMap((f) => f.discovery.warnings);
    const readable = await this.readPredicate(wsId, audience, skills.map((s) => `${s.path}/SKILL.md`));
    const tree = await compileMarketplace({
      disk: this.disk,
      kbRoot,
      skills,
      plugins,
      membership,
      readable,
      options: { ...this.marketplace, sourceCommit },
    });
    // Discovery's warnings ride with the compile's: a plugin left out for a
    // malformed manifest or an unresolved MCP profile is otherwise an
    // omission nobody can diagnose from the tree alone.
    return { ...tree, warnings: [...discoveryWarnings, ...tree.warnings], sourceCommit };
  }

  // --- internal --------------------------------------------------------------

  private async checkout(): Promise<{ wsId: string; kbRoot: string }> {
    const wsId = (await this.workspaceService.getOrCreateForBranch(this.kb.defaultBranch)).id;
    return { wsId, kbRoot: path.join(await this.workspaceService.getWorkspacePath(wsId), this.kbDirName) };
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
    wsId: string,
    audience: CompileAudience,
    docPaths: string[],
  ): Promise<(repoPath: string) => Promise<boolean>> {
    if ('userEmail' in audience) {
      const { userEmail } = audience;
      const verdicts = docPaths.length
        ? await this.accessControl.canReadBatch(wsId, userEmail, docPaths)
        : new Map<string, boolean>();
      const batched = new Set(docPaths);
      const asked = new Map<string, boolean>();
      return async (p) => {
        if (batched.has(p)) return verdicts.get(p) === true;
        const hit = asked.get(p);
        if (hit !== undefined) return hit;
        const verdict = (await this.accessControl.canRead(wsId, userEmail, p)) === true;
        asked.set(p, verdict);
        return verdict;
      };
    }
    const cache = new Map<string, boolean>();
    return async (p) => {
      const hit = cache.get(p);
      if (hit !== undefined) return hit;
      let verdict = false;
      try {
        verdict = !(await this.accessControl.eligibleReaders(wsId, p)).restricted;
      } catch {
        verdict = false;
      }
      cache.set(p, verdict);
      return verdict;
    };
  }
}
