/**
 * Plugins — the folders under `Plugins/` that carry a team's skills and the
 * tools those skills need. A plugin is a FOLDER, never a role: one access
 * boundary, one place, derived from the path exactly the way `pluginOfPath`
 * derives it.
 *
 * A plugin is a folder that carries a manifest. A bare directory under
 * `Plugins/` is not a plugin (git cannot record an empty folder, so deleted
 * plugins leave empty directories on live checkouts).
 *
 * Who is shown a plugin follows the access rules on its folder:
 *
 *   - Member: the caller can read the folder (`canRead`).
 *   - Manager: the caller can write the folder, or is an Admin who can read
 *     it (`canWrite`). A manager changes who has access.
 *   - Anyone else sees the plugin locked, and may ask to join, unless the
 *     plugin is private.
 *
 * A private plugin is one whose folder denies read to everyone and names
 * only people. It is absent from the response for everyone who cannot read
 * it, an Admin included: its name, counts and principals never leave the
 * backend. A personal plugin is private.
 *
 * A request to join is a row. Whoever manages the plugin approves or
 * declines it on the plugin's page. An approval gives read at once.
 */

export type { PluginMembership } from '../skills/index.js';

/** Access-rule principals as the resolver hands them back. */
export interface ResolvedPrincipals {
  roles: string[];
  users: { name: string; email: string }[];
}

export interface ResolvedReaders extends ResolvedPrincipals {
  restricted: boolean;
}

/** One plugin as `GET /api/plugins` reports it, resolved for ONE caller. */
export interface PluginSummary {
  /** The plugin's identity — its manifest name, e.g. `gtm`. */
  name: string;
  /** What a person sees it called, e.g. `GTM`. */
  displayName: string;
  /** Repo-relative constituent folders, e.g. `['Plugins/GTM']`. */
  folders: string[];
  /**
   * Repo-relative roots the plugin LINKS — its manifest's linked-skill roots
   * (`extensions["software.bevel.hexis"].skills`), or a bundle's
   * `sourceSkillRoots`.
   *
   * Served because a plugin's page has to say which of its cards live
   * somewhere else. A SKILL carries its own membership record (linked or
   * inline); a TOOL carries none — a `.tool` sitting beside the skills under
   * a linked root reaches the plugin exactly the way those skills do, and
   * these roots are the only thing that says so.
   */
  linkedRoots: string[];
  /** Whether this platform writes the plugin's links — see `PluginCatalogEntry`. */
  linksAreManaged: boolean;
  /**
   * Per caller: the caller can read the folder (membership). A plugin the
   * caller cannot read is returned locked, unless it is private: then it is
   * not returned at all.
   */
  canRead: boolean;
  /**
   * Per caller: may change who has access. True for whoever can write the
   * folder, and for an Admin who can read it. An Admin shut out of a private
   * plugin does not manage it.
   */
  canWrite: boolean;
  /**
   * Per caller: the caller holds the `owner` verb on the folder. Only a
   * grant of `owner` gives it: the Admin floor does not. Deleting the plugin
   * is the owner's verb (the DELETE route asks the same verdict). Someone
   * who only writes the folder does not get it.
   */
  isOwner: boolean;
  /** Caller-INDEPENDENT total (the plugin's whole content, not the caller's slice). */
  skillCount: number;
  toolCount: number;
  /**
   * Caller-INDEPENDENT: how many of the plugin's LINKED skills its members
   * cannot read — the link is in the manifest, but the skill folder no
   * longer grants the plugin's readers. Counted here, from the unfiltered
   * link index, because the people who most need the warning are the
   * plugin's managers, and they are exactly the people a missing grant
   * locks out: a count derived from what the caller can read would be zero
   * for them. Zero for a plugin whose links are not managed here.
   */
  brokenLinks: number;
  /** For display: "Run by …" (fallback chain: owners → writers → 'the workspace admins'). */
  owners: ResolvedPrincipals;
  writers: ResolvedPrincipals;
  readers: ResolvedReaders;
  /** The plugin's own rules keep it private. See `PluginCatalogEntry.isPrivate`. */
  isPrivate: boolean;
  /** What discovery left out of this plugin and why — see `PluginCatalogEntry.warnings`. */
  warnings: string[];
  /**
   * The caller has asked to join this plugin and the ask still stands: a
   * pending request. False again once it is answered: the ask is over, and
   * the person may make it again. Always false for a member.
   */
  hasRequested: boolean;
  /** The pending request's id; null when there is none. */
  requestId: string | null;
}

/**
 * The caller-INDEPENDENT slice of a plugin — what `catalog()` computes once and
 * caches. The per-caller verdicts (`canRead`/`canWrite`, and whether the plugin
 * appears at all) are resolved per request in the route.
 */
export interface PluginCatalogEntry {
  /** The plugin's identity — its manifest name. */
  name: string;
  /** What a person sees it called — the manifest's `displayName`, else its `name`. */
  displayName: string;
  folders: string[];
  /** The roots it links skills from — see `PluginSummary.linkedRoots`. */
  linkedRoots: string[];
  /**
   * Whether this platform writes the plugin's links (a native `plugin.json`)
   * — false for a plugin read from an external format, whose links are
   * edited in that repository and which the link endpoints refuse.
   */
  linksAreManaged: boolean;
  skillCount: number;
  toolCount: number;
  /** Linked skills the members cannot read — see `PluginSummary.brokenLinks`. */
  brokenLinks: number;
  owners: ResolvedPrincipals;
  writers: ResolvedPrincipals;
  readers: ResolvedReaders;
  /**
   * The rules on the plugin's folder deny read to everyone and name nobody
   * but people (`IAccessControl.ownFolderRules`). A personal plugin starts
   * so, and a person sets it to keep a plugin to a few named colleagues.
   * The Library marks such a plugin "Private", and it is listed only for
   * those who can read it. `readers` says who can use it.
   */
  isPrivate: boolean;
  /**
   * What discovery left out of THIS plugin and why, in plain words: an MCP
   * server its profile selects that the registry could not keep, a skill
   * root that is not a folder, a profile that does not exist. Attributed by
   * folder from the discovery warnings, with the folder prefix removed, so
   * the plugin's page can list them for the people who can fix the files —
   * the server log is not where a plugin's owner looks. Empty when nothing
   * was left out.
   */
  warnings: string[];
}

export interface IPluginIndexService {
  /** Caller-independent catalog part (folders, counts, principals) — cached 60s. */
  catalog(): Promise<PluginCatalogEntry[]>;
  /** Drop the cached catalog (call after a default-branch change under a plugin root). */
  invalidate(): void;
}
