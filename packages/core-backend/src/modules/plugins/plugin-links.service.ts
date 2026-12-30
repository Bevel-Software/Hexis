import path from 'node:path';
import {
  PLUGIN_MANIFEST_FILE,
  linkedSkillIds,
  normalizeSkillRoot,
  pluginManifestName,
  renderPluginManifest,
  skillUnderRoot,
  withLinkedSkillIds,
  type AuthUser,
} from '@bevel-software/platform-shared';
import type { WorkspaceService } from '../workspace/index.js';
import { isAbsence } from '../../shared/fs.contract.js';
import { mayChangeRules, type IAccessControl, type IAccessMutation } from '../access/index.js';
import { pluginPrincipalKey } from '../access-model/index.js';
import type { Principal } from '../access-model/index.js';
import { WorkspaceMutex } from '../kb-fs/index.js';
import type { IKeyedLock } from '../../contracts/state/index.js';
import { LOCKS } from '../../contracts/locks.js';
import type { ISkillService } from '../skills/index.js';
import { logger } from '../../shared/logging.js';
import type { PluginLinkIndex } from './plugin-links.js';
import type { KbContext } from '../../shared/kb-context.js';
import type { ReleasedPlaces } from '../spaces/index.js';

/** A plugin's manifest, and the repository and branch it is read from and committed to. */
interface ManifestAt {
  manifest: Record<string, unknown>;
  manifestRel: string;
  wsId: string;
  branch: string;
}

const log = logger('plugins');

/** Who may edit one skill root's access file, in the terms the banner names them. */
export interface LinkEditors {
  roles: string[];
  users: { name: string; email: string }[];
}

/** One link the automatic repair left alone, and why — see `repairAll`. */
export interface UnrepairedLink {
  /** Repo-relative root, as the manifest declares it. */
  root: string;
  /**
   * `needs-skill-write` — the viewer may not write the root's access file, so
   * nothing was attempted; `failed` — the write was attempted and did not
   * land; `denied` — both lines are already in the file and the link is still
   * not granted, which is a `deny` of the plugin at that root: nothing to
   * write, and only an editor removing the deny would change it. All three
   * leave the link broken and all three keep the banner.
   */
  reason: 'needs-skill-write' | 'failed' | 'denied';
  /** The skills the plugin's members still cannot read through the root. */
  skills: { path: string; name: string }[];
  /** Who can repair it from the skill page. */
  editors: LinkEditors;
}

/** What one page-open repair did and what it could not do. */
export interface LinkRepairReport {
  /** Roots whose two grant lines are now in place (silent: nothing to show). */
  repaired: string[];
  /** What is still broken, and who can fix it. */
  skipped: UnrepairedLink[];
}

/** A refusal the route passes through: message + HTTP status + a machine-readable kind. */
export class PluginLinkError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'PluginLinkError';
  }
}

/**
 * Linking shared skills into plugins — the writer behind "add an existing
 * skill to this plugin".
 *
 * A link is TWO edits that only make sense together:
 *
 *   1. the skill's root goes into the plugin manifest's
 *      `extensions["software.bevel.hexis"].skills` list (see
 *      `HEXIS_LINKED_SKILLS_KEY`), which is what the catalog, the plugin page
 *      and the compiled distribution read;
 *   2. the rules on the skill's folder grant `read` to
 *      `plugin/<Name>/read` and `write` to `plugin/<Name>/write`, which is
 *      what lets the plugin's members actually read it — ownership decides,
 *      the plugin is a view (see `plugin-principals.ts`).
 *
 * Which is why linking needs write on BOTH sides: on the plugin folder (to
 * edit its manifest) and on the skill's root (to edit its access rules). A
 * manager who lacks the second gets a 409 the UI turns into "request write
 * access", not a link that silently shares nothing.
 *
 * Unlinking removes the manifest entry, and revokes the two tokens only when
 * the actor may edit the skill's rules — otherwise the grant stays, and the
 * skill page says so, for a skill editor to remove.
 *
 * Repair re-grants the tokens for a link that exists but whose grant was
 * hand-removed — the amber dot's one action, run one link at a time from the
 * skill page, or over a whole plugin's links by `repairAll` the moment
 * somebody who may write that plugin opens its page.
 *
 * Every operation is serialised on BOTH sides it writes — the plugin's
 * manifest slug (the same key provisioning locks on) and the skill root that
 * carries the grant. The manifest is written as any file of a space is: its
 * node at once, and git follows. The grants are rules: they apply at
 * once, and are in the record of access changes.
 */
export class PluginLinksService {
  private readonly locks: WorkspaceMutex;

  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly accessControl: IAccessControl,
    /** Grants and revokes the links' tokens; the composition root owns the implementation. */
    private readonly mutation: IAccessMutation,
    private readonly skillService: ISkillService,
    private readonly links: PluginLinkIndex,
    private readonly kb: KbContext,
    private readonly events?: {
      emit(event: { kind: 'fs-tree-changed'; workspaceId: string; branch: string }): void;
    },
    private readonly onChanged?: () => void,
    /** The deployment's lock: one link operation per plugin and skill root, across workers. */
    sharedLocks?: IKeyedLock,
  ) {
    this.locks = new WorkspaceMutex(LOCKS.pluginLinks, sharedLocks);
  }

  private get kbDirName(): string {
    return this.kb.kbDirName;
  }

  async link(user: AuthUser, plugin: string, rawRoot: string): Promise<{ root: string; skills: string[] }> {
    const folder = await this.pluginFolder(plugin);
    const root = this.rootOrThrow(rawRoot);
    await this.requirePluginWrite(user, folder);
    const id = await this.skillIdAt(root);
    if (id === null) {
      throw new PluginLinkError(`"${root}" is no released skill. Link a skill folder.`, 422, { kind: 'no-skills', root });
    }
    if (!(await this.mayChangeRules(user.email, root))) {
      // The manager may edit the plugin but not the skill's rules — the link
      // would share nothing. The UI offers the request path on this shape.
      throw new PluginLinkError(
        `You can't change who may read "${root}". Ask its editors for write access first.`,
        409,
        { kind: 'needs-skill-write', root },
      );
    }
    return this.locks.runAll(this.lockKeys(folder, root), async () => {
      const manifestAt = await this.readManifest(folder);
      const ids = linkedSkillIds(manifestAt.manifest);
      // Manifest FIRST, grant second, deliberately in this order. The
      // manifest is a file of the plugin's space and the grant is a rule of
      // the skill's, so there is no single change to be had; what can be
      // chosen is which half-state a failure leaves. Listed-but-not-
      // shared is the visible one: the link index reports the missing grant,
      // the card wears the amber dot, and Repair finishes the job. The other
      // order would leave shared-but-not-listed — an over-share nothing
      // surfaces.
      const linking = entriesLinking(ids, id, root);
      if (linking.length === 0) await this.writeManifest(user, manifestAt, withLinkedSkillIds(manifestAt.manifest, [...ids, id]));
      await this.grantTokens(user, folder, await this.grantPlace(user, linking, id, root));
      this.changed(manifestAt);
      return { root, skills: [root] };
    });
  }

  async unlink(user: AuthUser, plugin: string, rawRoot: string): Promise<{ root: string; revoked: boolean }> {
    const folder = await this.pluginFolder(plugin);
    const root = this.rootOrThrow(rawRoot);
    await this.requirePluginWrite(user, folder);
    return this.locks.runAll(this.lockKeys(folder, root), async () => {
      const manifestAt = await this.readManifest(folder);
      const ids = linkedSkillIds(manifestAt.manifest);
      const id = await this.skillIdAt(root);
      const linking = id === null ? [] : entriesLinking(ids, id, root);
      if (linking.length === 0) {
        throw new PluginLinkError(`"${root}" is not linked into ${folder}.`, 404, { kind: 'not-linked', root });
      }

      // Revoke FIRST, manifest second — the mirror of `link`'s ordering and
      // for the same reason: a failure between the two must leave the
      // visible half-state (listed, no grant → amber dot, Repair), never the
      // silent one (unlisted, still shared). Revoke only where the actor may
      // edit the skill's rules; otherwise the grant stays for a skill editor
      // to remove — never a silent no-op that pretends it happened.
      // A folder an entry from before 1.0 names carries the grant itself: it
      // is revoked there too, since the entry goes.
      const granted = [...new Set([root, ...linking.filter((entry) => entry !== id)])];
      let revoked = true;
      for (const place of granted) {
        if (!(await this.mayChangeRules(user.email, place))) {
          revoked = false;
          continue;
        }
        const at = this.places.of(place);
        for (const principal of this.tokens(folder)) {
          await this.mutation.revoke(at.wsId, 'folder', at.path, principal, { userId: user.id });
        }
      }
      await this.writeManifest(user, manifestAt, withLinkedSkillIds(manifestAt.manifest, ids.filter((other) => !linking.includes(other))));
      this.changed(manifestAt);
      return { root, revoked };
    });
  }

  /**
   * Re-grant one link's two tokens. The skill EDITOR's verb (the plugin side
   * is not consulted): the amber dot's one manual action, and the single
   * write the automatic repair runs too — see {@link repairAll}.
   *
   * `written` says whether a rule changed. A root that already carried both
   * grants is left alone and reports false. For a root the index called
   * ungranted that means the grants are not what is missing (a denial beside
   * them is): the automatic repair reads it as still broken, not as
   * repaired. The record of access changes says who repaired what.
   */
  async repair(user: AuthUser, plugin: string, rawRoot: string): Promise<{ root: string; written: boolean }> {
    const folder = await this.pluginFolder(plugin);
    const root = this.rootOrThrow(rawRoot);
    // Everything under the lock, the manifest read included: a repair that
    // checked the link and then waited on an unlink would re-grant a skill
    // the manifest no longer names.
    return this.locks.runAll(this.lockKeys(folder, root), async () => {
      const manifestAt = await this.readManifest(folder);
      const id = await this.skillIdAt(root);
      const linking = id === null ? [] : entriesLinking(linkedSkillIds(manifestAt.manifest), id, root);
      if (id === null || linking.length === 0) {
        throw new PluginLinkError(`"${root}" is not linked into ${folder}.`, 404, { kind: 'not-linked', root });
      }
      if (!(await this.mayChangeRules(user.email, root))) {
        throw new PluginLinkError(`You can't change who may read "${root}".`, 403, {
          kind: 'needs-skill-write',
          root,
        });
      }
      const written = await this.grantTokens(user, folder, await this.grantPlace(user, linking, id, root));
      this.changed(manifestAt);
      return { root, written };
    });
  }

  /**
   * Repair EVERY link of `plugin` that is missing its grants — what opening
   * the plugin's page runs for someone who may write the plugin.
   *
   * Two gates, in this order: the caller must be able to write the PLUGIN
   * (this is the plugin's page repairing its own links, not a way to write
   * other people's access files), and then, per root, to write that root's
   * access file. A root they cannot write is left exactly as it is and comes
   * back in `skipped` with the people who CAN write it, which is the sentence
   * the banner then says. Nothing comes back for a root that was repaired:
   * the commit is the trace, the page simply renders with the link healthy.
   *
   * Root by root through {@link repair} — the same write, the same manifest
   * check, the same pair of locks — so the automatic path and the button on
   * the skill page can never write different things. Each root's failure is
   * caught into `skipped`: one unwritable file must not cost the others their
   * repair, nor the page its render.
   *
   * A root the repair did not have to write is NOT repaired. The work list
   * holds only roots the index called ungranted, so a root whose two lines
   * were already there is broken by something the lines cannot fix — a `deny`
   * of the plugin in that same file — and reporting it repaired would hide
   * the one link the writer opening this page could not see anywhere else.
   */
  async repairAll(user: AuthUser, plugin: string): Promise<LinkRepairReport> {
    const folder = await this.pluginFolder(plugin);
    await this.requirePluginWrite(user, folder);
    // Read the work list ONCE, before the first write: `repair` invalidates
    // the index, and re-reading it per root would rebuild the whole membership
    // between every commit.
    const work = (await this.links.membership()).byPlugin.get(folder)?.ungrantedRoots ?? [];
    if (work.length === 0) return { repaired: [], skipped: [] };
    const named = new Map((await this.skillService.listSkills(undefined)).map((s) => [s.path, s.name]));
    const repaired: string[] = [];
    const skipped: UnrepairedLink[] = [];
    const leftBroken = async (item: (typeof work)[number], reason: UnrepairedLink['reason']) => {
      skipped.push({
        root: item.root,
        reason,
        skills: item.skills.map((path) => ({ path, name: named.get(path) ?? path.split('/').pop() ?? path })),
        editors: await this.editorsOf(item.root),
      });
    };
    for (const item of work) {
      try {
        const { written } = await this.repair(user, folder, item.root);
        if (written) repaired.push(item.root);
        else await leftBroken(item, 'denied');
      } catch (err) {
        const needsWrite = err instanceof PluginLinkError && err.payload.kind === 'needs-skill-write';
        if (!needsWrite) log.warn('automatic link repair failed:', { plugin: folder, root: item.root, err });
        await leftBroken(item, needsWrite ? 'needs-skill-write' : 'failed');
      }
    }
    return { repaired, skipped };
  }

  // --- internal --------------------------------------------------------------

  /**
   * Who may edit a root's access file — the principals the banner names as
   * the people who can repair a link this viewer cannot.
   *
   * Plugin principals are dropped: `plugin/gtm/write` is a real holder of the
   * verb, and naming it in a sentence addressed to a person says nothing they
   * could act on. The eligible lists carry emails and no display names, so an
   * email stands in — every name here has to be something a reader can go and
   * ask. A lookup that fails names nobody rather than failing the whole
   * repair — the banner has a sentence for that.
   */
  private async editorsOf(root: string): Promise<LinkEditors> {
    try {
      const at = this.places.of(root);
      const writers = await this.accessControl.eligibleWriters(at.wsId, at.path);
      return {
        roles: writers.principals
          ? writers.principals.filter((p) => p.kind !== 'plugin').map((p) => p.name)
          : writers.roles,
        users: writers.users.map((u) => ({ name: u.name || u.email, email: u.email })),
      };
    } catch (err) {
      log.warn("couldn't resolve a skill root's editors:", { root, err });
      return { roles: [], users: [] };
    }
  }

  /**
   * ONE reservation for both sides of a link: the plugin's manifest AND the
   * skill root's access.md. Two plugins linking the same root write the same
   * file, and serialising on the plugin alone let them interleave, one splice
   * overwriting the other's grant. `runAll` takes both keys atomically, so
   * nothing nests and no ordering discipline is needed.
   */
  private lockKeys(folder: string, root: string): string[] {
    return [`plugin:${pluginManifestName(folder)}`, `root:${root}`];
  }

  /**
   * The two grants a link carries: members read, managers write — written as
   * the CANONICAL keys (slugged name), the spelling every comparison uses, so
   * a repeated link finds its grant and an unlink finds what to revoke
   * whatever the folder is called.
   */
  private tokens(folder: string): Principal[] {
    const slug = pluginManifestName(folder);
    return [
      { kind: 'role', role: pluginPrincipalKey(slug, 'read') },
      { kind: 'role', role: pluginPrincipalKey(slug, 'write') },
    ];
  }

  /**
   * The two rules of a link. Returns whether anything changed, so a caller
   * can tell a repair that wrote from one that had nothing to write. A root
   * that denies the plugin one of the two is not one a repair fixed, whatever
   * else it wrote there: it answers false, and the link stays reported.
   */
  private async grantTokens(user: AuthUser, folder: string, root: string): Promise<boolean> {
    const [read, write] = this.tokens(folder);
    const at = this.places.of(root);
    // A denial at the root is its editors' decision: a link never lifts it.
    const a = await this.mutation.grant(at.wsId, 'folder', at.path, 'read', read!, { userId: user.id }, { keepDenial: true });
    const b = await this.mutation.grant(at.wsId, 'folder', at.path, 'write', write!, { userId: user.id }, { keepDenial: true });
    return !a.denied && !b.denied && (a.changed || b.changed);
  }

  /**
   * Where the grant of a link goes: the skill's folder, or, for a skill
   * linked by an entry from before 1.0, the folder that entry names, which
   * is where the link index looks for it. Refused when the person may not
   * change the rules there.
   */
  private async grantPlace(user: AuthUser, linking: readonly string[], id: string, root: string): Promise<string> {
    const place = linking.find((entry) => entry !== id) ?? root;
    if (place !== root && !(await this.mayChangeRules(user.email, place))) {
      throw new PluginLinkError(`You can't change who may read "${place}". Ask its editors for write access first.`, 409, {
        kind: 'needs-skill-write',
        root: place,
      });
    }
    return place;
  }

  /** Whoever may change the rules of a skill: its writers, and an admin who may read it. Asked where it is kept. */
  private mayChangeRules(email: string, root: string): Promise<boolean> {
    const at = this.places.of(root);
    return mayChangeRules(this.accessControl, at.wsId, email, at.path);
  }

  private rootOrThrow(raw: string): string {
    const root = normalizeSkillRoot(raw);
    if (root === null) {
      throw new PluginLinkError('A skill path must be a repo-relative folder path.', 422, { kind: 'bad-root' });
    }
    return root;
  }

  /** The id of the released skill whose folder is `root` — the catalog's answer — or null. */
  private async skillIdAt(root: string): Promise<string | null> {
    return (await this.skillService.listSkills(undefined)).find((s) => s.path === root)?.name ?? null;
  }

  /**
   * The exact on-disk plugin folder for `name`, or 404. Personal folders are
   * not plugins, but that is the MEMBERSHIP's verdict (discovery marks the
   * `personal-*` prefix personal only directly under the root), not a rule
   * on the name — a nested plugin may be called anything.
   */
  private async pluginFolder(name: string): Promise<string> {
    const trimmed = name.trim();
    if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) {
      throw new PluginLinkError('Unknown plugin', 404, { kind: 'unknown-plugin' });
    }
    const membership = await this.links.membership();
    const links = membership.byPlugin.get(trimmed);
    if (!links) {
      throw new PluginLinkError('Unknown plugin', 404, { kind: 'unknown-plugin' });
    }
    if (!links.linksAreManaged) {
      // A dialect plugin's links live in a file this platform does not write.
      throw new PluginLinkError(`${trimmed} is read from an external plugin format; its links cannot be edited here.`, 409, {
        kind: 'read-only-links',
      });
    }
    return trimmed;
  }

  /** The repo-relative folder of a known plugin (any depth). */
  private async folderOf(plugin: string): Promise<string> {
    const links = (await this.links.membership()).byPlugin.get(plugin);
    if (!links) throw new PluginLinkError('Unknown plugin', 404, { kind: 'unknown-plugin' });
    return links.folder;
  }

  private async requirePluginWrite(user: AuthUser, plugin: string): Promise<void> {
    const at = this.places.of(await this.folderOf(plugin));
    if (!(await this.accessControl.canWrite(at.wsId, user.email, at.path))) {
      // Same answer as an unknown plugin, so probing confirms nothing.
      throw new PluginLinkError('Unknown plugin', 404, { kind: 'unknown-plugin' });
    }
  }

  /** Write the plugin's manifest on its repository's default branch, as `user`. */
  private async writeManifest(user: AuthUser, at: ManifestAt, manifest: Record<string, unknown>): Promise<void> {
    // As the person: the manifest's node is written, and git follows.
    await this.workspaceService.writeFile(at.wsId, at.manifestRel, `${JSON.stringify(manifest, null, 2)}\n`, { author: user });
  }

  /** The plugin's manifest, read on the default branch of the repository that holds the plugin. */
  private async readManifest(plugin: string): Promise<ManifestAt> {
    const folder = await this.folderOf(plugin);
    const place = this.places.of(folder);
    const wsId = place.wsId;
    const manifestRel = `${this.kbDirName}/${place.path}/${PLUGIN_MANIFEST_FILE}`;
    let manifest: Record<string, unknown> | null = null;
    let text: string | null = null;
    try {
      text = await this.workspaceService.readFile(wsId, manifestRel);
    } catch (err) {
      // Only a PROVEN absence gets the fresh minimal manifest a pre-manifest
      // folder deserves. Any other failure must surface: the caller writes the
      // manifest back, and a skeleton over a real one would erase its
      // version, description and MCP extension block.
      if (!isAbsence(err)) throw err;
    }
    if (text !== null) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          manifest = parsed as Record<string, unknown>;
        }
      } catch {
        /* unparsable */
      }
      if (manifest === null) {
        throw new PluginLinkError(
          `${manifestRel} is not a JSON object; fix the manifest before changing its links.`,
          422,
          { kind: 'bad-manifest' },
        );
      }
    }
    return {
      manifest: manifest ?? (JSON.parse(renderPluginManifest(path.posix.basename(folder))) as Record<string, unknown>),
      manifestRel,
      wsId,
      branch: place.branch,
    };
  }

  private changed(at: ManifestAt): void {
    this.links.invalidate();
    this.onChanged?.();
    this.events?.emit({ kind: 'fs-tree-changed', workspaceId: at.wsId, branch: at.branch });
  }

  /** Where a catalogue path is kept. Until told: nowhere. */
  private places: Pick<ReleasedPlaces, 'of'> = {
    of: () => {
      throw new Error('the spaces are not known yet');
    },
  };

  /** Say where the Skills & Tools spaces are. The spaces are built after this service. */
  setSpaces(places: Pick<ReleasedPlaces, 'of'>): void {
    this.places = places;
  }
}

/**
 * The entries of a manifest that link the skill `id` kept at `root`: its id,
 * or, in a manifest written before 1.0, its folder or a folder of skills
 * above it.
 */
function entriesLinking(entries: readonly string[], id: string, root: string): string[] {
  return entries.filter((entry) => entry === id || skillUnderRoot(root, entry));
}
