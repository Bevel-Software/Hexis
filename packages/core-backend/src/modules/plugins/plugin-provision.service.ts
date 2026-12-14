/**
 * Plugin provisioning — the ONE privileged door for bringing a `Plugins/<name>/`
 * folder into existence, and (via {@link PluginProvisionService.deletePlugin})
 * for taking one back out of it.
 *
 * Creating a plugin is the one operation the access rules cannot govern
 * from inside: the folder that will carry the rules does not exist yet, and
 * the rule above it (`write: Admin`) says no. So the write gate stays
 * strict for everyone, and the privilege lives here, named, behind its own
 * endpoint.
 *
 * What a provision is: the folder's node and its rules, in one transaction,
 * so the rules exist before the first commit lands; then one exclusive write
 * of the folder's first file (flag `wx`, so two concurrent creators race for
 * the filesystem, not for the overwrite) and one synchronous commit and push.
 *
 * Two shapes:
 *
 *   - A named plugin: its creator reads, writes and owns it. Anyone signed
 *     in may see it listed and ask to join.
 *   - A personal folder (`<root>/personal/<email part>-<id>`): private. Read
 *     is denied to everyone and only the owner is named, so nobody else can
 *     see it exists. Created lazily (ensure semantics), and found by the
 *     owner's id. Two roots have one: the plugins root (the person's skills
 *     and tools, with a manifest) and the knowledge root (their private
 *     knowledge). One door serves both.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { IFsProbe } from '../../shared/fs.contract.js';
import type { Discovery, PluginSource } from './discovery/plugin-source.js';

import {
  PLUGIN_MANIFEST_FILE,
  PLUGIN_SKILLS_DIR,
  pluginDisplayNameOf,
  pluginIdentityOf,
  pluginManifestName,
  renderPluginManifest,
  PERSONAL_DIR,
  PERSONAL_PLUGIN_PREFIX,
  isPersonalPluginDir,
  isPersonalPluginFolder,
  isReservedPersonalPluginName,
  personalFolderPath,
  personalLeafHoldsId,
  personalPluginFolderName,
  validateFilename,
  type AuthUser,
} from '@bevel-software/platform-shared';
import type { KbContext } from '../../shared/kb-context.js';
import type { WorkspaceService } from '../workspace/index.js';
import type { IAccessControl } from '../access/index.js';
import { canonicalEmail, creatorPrincipal, validatePrincipal, type Creator } from '../access-model/index.js';
import type { IAccessRules, RuleWriter } from '../access-index/index.js';
import { repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';
import { utf8Text } from '../../shared/utf8-text.js';
import { spaceHolding, type ReleasedPlaces, type SpaceView } from '../spaces/index.js';
import { discoverInSpaces, type SpacePlugins } from './discovery/space-plugins.js';
import { WorkspaceMutex } from '../kb-fs/index.js';
import type { IKeyedLock } from '../../contracts/state/index.js';
import { LOCKS } from '../../contracts/locks.js';

/** Commit machinery the provision rides — the pending-commit pipeline, run inline. */
export interface ProvisionCommitDriver {
  runPendingCommit(
    workspaceId: string,
    branch: string,
    targetPath: string,
    user: AuthUser,
    /** `summary` overrides the path-derived commit subject — see `GitService.commitFile`. */
    opts?: { systemAuthorized?: boolean; summary?: string },
  ): Promise<void>;
}

/**
 * A directory's entries, or null when there is no such directory. ONLY
 * absence reads as "nothing there": a listing that fails for any other
 * reason (permissions, I/O) throws, because "the folder is not there" and
 * "the folder could not be read" must never collapse into one answer — the
 * first is a 404 to a caller, the second an outage an operator must see.
 */
async function listDirOrIncomplete(
  disk: IFsProbe,
  dir: string,
  repoRel: string,
): Promise<Array<{ name: string; isDirectory(): boolean }> | null> {
  try {
    return await disk.listDir(dir);
  } catch {
    // The same refusal a hole in discovery gets: this listing is one more
    // read the operation needed and could not have.
    throw incompleteDiscovery([repoRel]);
  }
}

/** The refusal for a discovery with a hole in it: a name cannot be checked, an identity cannot be known. */
function incompleteDiscovery(unreadable: string[]): PluginProvisionError {
  return new PluginProvisionError(
    `Some of the knowledge base could not be read (${unreadable.join(', ')}), so the plugin cannot be checked against every other. Try again, or ask an admin.`,
    503,
  );
}

export interface ProvisionedPlugin {
  /** The folder's path below `Plugins/` — `GTM`, or `Teams/GTM` for one made inside a grouping folder. */
  folder: string;
  /** The same folder, repo-relative — `Plugins/Teams/GTM` — as the file tools address it. */
  path: string;
  /** Where its skills go: `<path>/skills`, each skill a subfolder holding a `SKILL.md`. */
  skillsDir: string;
  /** The plugin's identity — the manifest name written for it. */
  name: string;
  /**
   * What a person sees it called — the manifest's `displayName`, which is the
   * name the creator typed, trimmed. Exactly as persisted: the answer and the
   * file on disk can never say two different things.
   */
  displayName: string;
  /** False when an ensure found the folder already there. */
  created: boolean;
}

/** The caller's personal knowledge folder, as `my_knowledge_folder` answers it. */
export interface PersonalKnowledgeFolder {
  /** Repo-relative: `<knowledge root>/personal/<email part>-<id>`, the path the file tools address. */
  path: string;
  /** False when the folder was already there. */
  created: boolean;
}

/**
 * How many names a personal knowledge folder is tried at before the request
 * is refused: the first, then `-2-` up to this. Each taken name is one
 * earlier address with the same email part, or a folder somebody else made.
 */
export const PERSONAL_FOLDER_CANDIDATES = 20;

/** A refusal the route can pass through: message + HTTP status. */
export class PluginProvisionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'PluginProvisionError';
  }
}

/** The one shape every provisioning answer has: the folder as the catalogue names it, and where its skills go. */
function provisioned(path: string, name: string, displayName: string, created: boolean): ProvisionedPlugin {
  return { folder: path, path, skillsDir: `${path}/${PLUGIN_SKILLS_DIR}`, name, displayName, created };
}

/** Where a provisioning write happens: a folder of a repository's default branch. */
interface Place {
  readonly wsId: string;
  readonly branch: string;
  /** The folder from the repository's root. */
  readonly folder: string;
  /** The same folder as the catalogue names it. */
  readonly listed: string;
}

export class PluginProvisionService {
  /**
   * Serialises creations and deletions by MANIFEST SLUG
   * (`pluginManifestName(name)`). The wx write arbitrates same-path races,
   * but the identity the collision checks defend is the slug: case-variants
   * (`GTM`/`gtm`) and distinct spellings (`Sales Team`/`Sales-Team`) all
   * derive the same key, so no two requests that would publish one manifest
   * name can hold the lock at once.
   */
  private readonly creations: WorkspaceMutex;

  /**
   * Run `fn` holding the creation lock of every plugin name in `names` — for
   * a writer outside this service that publishes plugins of its own (a
   * starter pack) and whose name check and commit must be one step against
   * a creation or a deletion of the same name. The set is taken in one
   * `runAll`; `fn` must not take this lock again (see `WorkspaceMutex`).
   */
  withIdentities<T>(names: string[], fn: () => Promise<T>): Promise<T> {
    return this.creations.runAll(
      names.map((name) => `plugin:${pluginManifestName(name)}`),
      fn,
    );
  }

  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly commits: ProvisionCommitDriver,
    private readonly accessControl: Pick<IAccessControl, 'ownFolderRules' | 'rulesUnder' | 'rulesChanged'>,
    /** Where the rules of a new folder are written. */
    private readonly rules: Pick<IAccessRules, 'write'>,
    /** Every live space, as this worker knows them. */
    private readonly spaces: () => readonly SpaceView[],
    /** Where a catalogue path is kept, and which spaces hold skills and plugins. */
    private readonly places: Pick<ReleasedPlaces, 'of' | 'skillsSpaces'>,
    private readonly kb: KbContext,
    private readonly events: { emit(event: { kind: 'fs-tree-changed'; workspaceId: string; branch: string }): void } | undefined,
    /** Which names are TAKEN is discovery's answer — the same one every catalog gets. */
    private readonly source: PluginSource,
    private readonly disk: IFsProbe,
    /** The deployment's lock: one creation or deletion per plugin name, across workers. */
    sharedLocks?: IKeyedLock,
  ) {
    this.creations = new WorkspaceMutex(LOCKS.plugin, sharedLocks);
  }

  private get kbDirName(): string {
    return this.kb.kbDirName;
  }

  /** Where the personal plugins are, until personal spaces are kept in the database. */
  private get pluginsRoot(): string {
    return this.kb.layout.pluginsDir;
  }

  /**
   * Create a plugin called `name` in `where`: a Skills & Tools space
   * (`<Space>`) or a folder of one (`<Space>/<folder>`), for `user`. Throws
   * `PluginProvisionError` 422 on a name the filesystem or the model cannot
   * carry, 409 when the name is taken (case-insensitively — the workspaces
   * live on case-insensitive filesystems too, where `GTM` and `gtm` are one
   * folder), 404 when `where` names no folder of a space.
   *
   * `where` must exist, and it must not be a plugin or sit inside one —
   * discovery claims a plugin's whole subtree, so a plugin made there would
   * be invisible to every catalog. The identity checks are the same in every
   * space and at any depth: a plugin's id is unique in the deployment.
   */
  async createPlugin(user: AuthUser, rawName: string, where: string): Promise<ProvisionedPlugin> {
    const name = rawName.trim();
    if (!name) throw new PluginProvisionError('A plugin needs a name.', 422);
    // NUL and control chars are exactly what a filesystem path cannot carry;
    // refusing them here keeps the refusal a 422 instead of the fs layer's 500.
    // eslint-disable-next-line no-control-regex
    if (/[/\\\u0000-\u001f\u007f]/.test(name) || name === '.' || name === '..' || name.startsWith('.')) {
      throw new PluginProvisionError(
        'A plugin name can\'t contain / or \\ or control characters, or start with a dot.',
        422,
      );
    }
    // Reserved BY SLUG, which subsumes the folder-name spelling: personal
    // folders publish manifests like any plugin, so "Personal Abc" (slug
    // `personal-abc`) squats the namespace exactly as "personal-abc" would —
    // a name-only check let it through.
    // `personal` itself is the folder everyone's personal plugin sits in.
    if (isReservedPersonalPluginName(name)) {
      // The message names the DERIVED slug: for a spelling like "Personal
      // Abc" the reservation is invisible in the name itself, and a refusal
      // the user can't trace to their input is a refusal they can't fix.
      throw new PluginProvisionError(
        `"${name}" would publish the manifest name "${pluginManifestName(name)}" — ` +
          `the name "${PERSONAL_DIR}" and the "${PERSONAL_PLUGIN_PREFIX}" namespace are reserved for personal folders. Pick another name.`,
        422,
      );
    }
    // The name is judged before the parent: a name that can never be created
    // is refused as such, not as "no such folder" or "discovery incomplete".
    const parent = await this.resolveParent(where);
    // Locked on the manifest SLUG, not the lowercased folder: the slug is the
    // identity the twin check below defends, and two spellings that collide
    // on it ("Sales Team" / "Sales-Team") must take the SAME lock or both
    // pass the check concurrently. Case-variants share a slug too, so this
    // key subsumes the old lowercase one — and deletion (below) derives its
    // key the same way, keeping delete/re-create of one name serialized.
    return this.creations.run(`plugin:${pluginManifestName(name)}`, async () => {
      const existing = await this.existingFolder(name, parent);
      if (existing !== null) {
        throw new PluginProvisionError(`A plugin named "${existing}" already exists.`, 409);
      }
      // Folder uniqueness is not manifest uniqueness: the manifest `name` is
      // a LOSSY slug of the folder (`Sales Team` and `Sales-Team` both
      // become `sales-team`), and it is the identity a conformant client
      // keys plugins on — two folders sharing it would be two plugins one
      // key, with no telling which a client resolves.
      const slugTwin = await this.pluginNamed(name);
      if (slugTwin !== null) {
        throw new PluginProvisionError(
          `"${name}" and the existing plugin "${slugTwin}" would share the manifest name ` +
            `"${pluginManifestName(name)}" — pick a more distinct name.`,
          409,
        );
      }
      const folder = parent.folder === '' ? name : `${parent.folder}/${name}`;
      // `name` is the creator's own spelling, trimmed — the folder's leaf AND
      // the display name persisted for it, whether or not it equals either.
      await this.provision(user, { ...parent, folder, listed: `${parent.listed}/${name}` }, { plugin: pluginManifestName(name), isPrivate: false }, name);
      return provisioned(`${parent.listed}/${name}`, pluginManifestName(name), name, true);
    });
  }

  /**
   * Where a catalogue folder is kept: the default branch of its space's
   * repository, and its path there. Refused when it is in no Skills & Tools
   * space, or names a folder outside one.
   */
  private placeOf(listed: string): Place {
    const place = this.places.of(listed);
    if (!place.space || place.space.app !== 'skills') {
      throw new PluginProvisionError(`"${listed}" is not in a Skills & Tools space.`, 404);
    }
    return { wsId: place.wsId, branch: place.branch, folder: place.path, listed };
  }

  /** Where a folder of any space is kept. Refused when no space holds it. */
  private anyPlace(listed: string): Place {
    const place = this.places.of(listed);
    if (!place.space) throw new PluginProvisionError(`"${listed}" is in no space, so nothing can be made there.`, 422);
    return { wsId: place.wsId, branch: place.branch, folder: place.path, listed };
  }

  /**
   * The folder a creation goes into. Validated AS GIVEN, segment by segment,
   * with the one rule every path here obeys (`validateFilename`, no
   * dot-prefix); it must exist with every component spelled as on disk; and
   * it must be a GROUPING folder — not a personal space, not a plugin, not
   * inside one, since discovery claims a plugin's subtree and a plugin made
   * there would be listed nowhere. A hole in discovery refuses, as for every
   * other provisioning write.
   */
  private async resolveParent(where: string): Promise<Place> {
    const listed = where.replace(/\/+$/, '');
    if (listed === '' || listed.split('/').some((s) => validateFilename(s) !== null || s.startsWith('.'))) {
      throw new PluginProvisionError(`"${where}" is not a folder name the knowledge base can carry.`, 422);
    }
    const place = this.placeOf(listed);
    if (isPersonalPluginDir(place.folder, this.kb.layout) || place.folder.split('/').some(isPersonalPluginFolder)) {
      throw new PluginProvisionError('A plugin cannot be made inside a personal space.', 422);
    }
    // The top of a space is there even before git holds a file in it.
    const top = this.places.of(listed).space?.folder === place.folder;
    if (!top && !(await this.exactFolderExists(place, place.folder))) {
      throw new PluginProvisionError(`There is no folder "${listed}".`, 404);
    }
    // Judged against every folder discovery CLAIMS, not only the plugins it
    // lists: a twin skipped for its slug still owns its subtree, and a
    // plugin made in there would be listed by no catalog.
    const { claimed, unreadable } = await this.discoveredAt(place.wsId);
    if (unreadable.length > 0) throw incompleteDiscovery(unreadable);
    const inside = claimed.find((c) => place.folder === c || place.folder.startsWith(`${c}/`));
    if (inside) {
      throw new PluginProvisionError(`"${listed}" is inside a plugin — a plugin cannot hold another plugin.`, 422);
    }
    return place;
  }

  /**
   * Ensure the caller's personal plugin exists — idempotent, found by the
   * stable user id at `<plugins root>/personal/<email part>-<id>`, made there
   * when absent. Returns `created: false` when it is already there, and with it
   * the `name` and `displayName` the existing manifest carries (see
   * {@link persistedNames}): the answer is what the file says when the call
   * reads it, so a repeated call with no edit in between answers as the call
   * that made the folder did.
   *
   * The manifest of a new one carries the identifier `personal-<id>`, as a
   * personal plugin's always has: the folder is where it lives, the
   * identifier is what grants and URLs spell, and a move changes only the
   * first. When a PLUGIN holds `personal` itself, a new personal plugin is
   * refused rather than made inside it, where discovery would count it as
   * part of somebody else's.
   */
  async ensurePersonalPlugin(user: AuthUser): Promise<ProvisionedPlugin> {
    const identity = personalPluginFolderName(user.id);
    return this.creations.run(`plugin:${pluginManifestName(identity)}`, async () => {
      const root = this.placeOf(this.pluginsRoot);
      const found = await this.findPersonalFolder(root, user);
      const leaf = found ?? personalFolderPath('', user).slice(1);
      const target: Place = { ...root, folder: `${root.folder}/${leaf}`, listed: `${root.listed}/${leaf}` };
      const alreadyThere = async (): Promise<ProvisionedPlugin> => {
        const { name, displayName } = await this.persistedNames(target, identity);
        return provisioned(target.listed, name, displayName, false);
      };
      if (found !== null) return alreadyThere();
      // A plugin that holds the place of personal folders would hold this one
      // too, and no catalogue would list it: refused, for an admin to rename.
      const { claimed, unreadable } = await this.discoveredAt(root.wsId);
      if (unreadable.length > 0) throw incompleteDiscovery(unreadable);
      const parent = `${root.folder}/${PERSONAL_DIR}`;
      if (claimed.some((c) => parent === c || parent.startsWith(`${c}/`))) {
        throw new PluginProvisionError(
          `A plugin holds "${root.listed}/${PERSONAL_DIR}", where personal folders go, so yours cannot be made. Ask an admin to rename that plugin.`,
          409,
        );
      }
      try {
        await this.provision(user, target, { plugin: pluginManifestName(identity), isPrivate: true }, identity);
      } catch (err) {
        // ENSURE semantics even under a race the lock cannot see (another
        // process, a checkout that appeared between check and write): the
        // folder existing is this method's success case, never its error.
        // Only when it is there: a 409 for another reason (the identity is
        // held by another folder, such as an old `personal-<id>`) is said.
        if (err instanceof PluginProvisionError && err.status === 409 && (await this.findPersonalFolder(root, user)) !== null) {
          return alreadyThere();
        }
        throw err;
      }
      return provisioned(target.listed, pluginManifestName(identity), identity, true);
    });
  }

  /**
   * Ensure the caller's personal KNOWLEDGE folder exists:
   * `<knowledge root>/personal/<email part>-<id>/`, holding nothing but a
   * placeholder file when made, with private rules on its node. The same
   * door as the personal plugin: one lock per person, one exclusive write,
   * one synchronous commit. It has no manifest, which only a plugin has. A
   * `personal` folder the knowledge base already had is the parent; its own
   * files are not touched.
   *
   * The folder a person is handed is one whose rules name THEM its owner and
   * nobody else ({@link findOwnKnowledgeFolder}). The id in a folder's name
   * narrows the search and proves nothing: anyone who may write under
   * `personal/` can make a folder carrying somebody's id, with rules that
   * read as private and name themselves a reader. So a folder holding the
   * id that is not the caller's by its rules is neither handed over nor
   * changed, and never keeps the caller from a folder: theirs is made at the
   * first free name, `<email part>-<id>` and then `<email part>-<n>-<id>`
   * from n = 2 ({@link personalFolderLeaf}). Grants spell an email: a person
   * whose address changed is no longer the owner the old folder names, and
   * gets a new one, also when the email part stayed the same. Past
   * {@link PERSONAL_FOLDER_CANDIDATES} names the request is refused (409).
   */
  async ensurePersonalKnowledgeFolder(user: AuthUser): Promise<PersonalKnowledgeFolder> {
    const root = this.kb.layout.knowledgeBaseDir;
    return this.creations.run(`personal-knowledge:${user.id}`, async () => {
      const found = await this.findOwnKnowledgeFolder(root, user);
      if (found !== null) return { path: found, created: false };
      const base = this.anyPlace(root);
      for (let n = 1; n <= PERSONAL_FOLDER_CANDIDATES; n++) {
        // A folder at the name with no rules of its own gets the private ones
        // here, before anything of the owner's goes in.
        const target = personalFolderPath(root, user, n);
        const inRepository = personalFolderPath(base.folder, user, n);
        try {
          await this.provision(user, { ...base, folder: inRepository, listed: target }, { plugin: null, isPrivate: true }, null);
          return { path: target, created: true };
        } catch (err) {
          if (!(err instanceof PluginProvisionError && err.status === 409)) throw err;
          // Made by a racing call, or rules that are not the caller's: only
          // the first is the person's folder; the other keeps its name.
          const raced = await this.findOwnKnowledgeFolder(root, user);
          if (raced !== null) return { path: raced, created: false };
        }
      }
      throw new PluginProvisionError(
        `No free name was found for your personal folder under ${root}/${PERSONAL_DIR}/: the first ${PERSONAL_FOLDER_CANDIDATES} names for it are taken. Ask an admin to remove the folders that are no longer used.`,
        409,
      );
    });
  }

  /**
   * The caller's personal knowledge folder below `<root>/personal/`, or null
   * when they have none. Theirs is a folder that holds their id
   * ({@link personalLeafHoldsId}) AND whose rules grant them `owner`
   * (`IAccessControl.ownFolderRules`); a folder holding the id under
   * somebody else's rules, or under none, is not a candidate, so its
   * existence is never told. The one found is handed over only when its
   * rules keep it to the caller alone: private, and naming no second
   * person. One that does not is theirs to put right (they own it), and is
   * refused by name with what is wrong, never used as private.
   */
  private async findOwnKnowledgeFolder(root: string, user: AuthUser): Promise<string | null> {
    const base = this.anyPlace(root);
    const wsId = base.wsId;
    const wsDir = await this.workspaceService.getWorkspacePath(wsId);
    const parentRel = `${root}/${PERSONAL_DIR}`;
    const inRepository = `${base.folder}/${PERSONAL_DIR}`;
    const entries = await listDirOrIncomplete(this.disk, path.join(wsDir, this.kbDirName, ...inRepository.split('/')), parentRel);
    const email = canonicalEmail(user.email);
    const owned: { leaf: string; rules: Awaited<ReturnType<IAccessControl['ownFolderRules']>> }[] = [];
    for (const e of entries ?? []) {
      if (!e.isDirectory() || !personalLeafHoldsId(e.name, user.id)) continue;
      const rules = await this.accessControl.ownFolderRules(wsId, `${inRepository}/${e.name}`);
      if (rules.ownerEmails.includes(email)) owned.push({ leaf: e.name, rules });
    }
    if (owned.length === 0) return null;
    if (owned.length > 1) {
      throw new PluginProvisionError(
        `More than one folder under ${parentRel}/ names you its owner (${owned.map((o) => o.leaf).join(', ')}). Keep one and remove the others, then ask again.`,
        409,
      );
    }
    const { leaf, rules } = owned[0]!;
    if (!rules.isPrivate || rules.readerEmails.some((named) => named !== email)) {
      throw new PluginProvisionError(
        `${parentRel}/${leaf}/ names you its owner, but its rules do not keep it private to you alone, so it was not used as your personal folder. ` +
          'Change its access so that read is denied to everyone and nobody but you is named, then ask again.',
        409,
      );
    }
    return `${parentRel}/${leaf}`;
  }

  /**
   * The personal PLUGIN folder of `user` below `<root>/personal/`, as
   * `personal/<leaf>`, or null. Found by the id ({@link personalLeafHoldsId}),
   * never by the email part. Two leaves can hold the same id only when ids
   * are not UUIDs and one is the other's tail (`a-b-7`, `b-7`); then the one
   * whose rules grant the user `owner` decides (`IAccessControl.ownFolderRules`), and a
   * tie is refused, naming none of them, rather than guessed.
   */
  private async findPersonalFolder(root: Place, user: AuthUser): Promise<string | null> {
    const wsDir = await this.workspaceService.getWorkspacePath(root.wsId);
    const parentRel = `${root.folder}/${PERSONAL_DIR}`;
    // Absent: nobody has a folder here yet. Unreadable: refused as incomplete,
    // never read as "absent" — that would make a second folder for someone.
    const entries = await listDirOrIncomplete(this.disk, path.join(wsDir, this.kbDirName, ...parentRel.split('/')), parentRel);
    const email = canonicalEmail(user.email);
    const leaves = (entries ?? []).filter((e) => e.isDirectory() && personalLeafHoldsId(e.name, user.id)).map((e) => e.name);
    let leaf = leaves[0];
    if (leaves.length > 1) {
      const named: string[] = [];
      for (const l of leaves) {
        if ((await this.accessControl.ownFolderRules(root.wsId, `${parentRel}/${l}`)).ownerEmails.includes(email)) named.push(l);
      }
      // No folder names: the other candidates are other people's, and the
      // caller may not learn that they exist.
      if (named.length !== 1) {
        throw new PluginProvisionError('More than one folder could be your personal plugin. Ask an admin to remove the one that is not.', 409);
      }
      leaf = named[0];
    }
    return leaf === undefined ? null : `${PERSONAL_DIR}/${leaf}`;
  }

  /**
   * Delete the plugin at the catalogue path `listed` — the whole folder, its
   * skills and tools included, in ONE commit. MECHANISM only: the route owns the
   * authorization (the caller must hold the `owner` verb on the folder;
   * this service never re-derives it), exactly as `createPlugin` leaves
   * "any signed-in user" to its endpoint.
   *
   * Shape mirrors a provision run in reverse, with the same failure
   * contract: the folder is PARKED (renamed to a dot-prefixed sibling the
   * scanners ignore) rather than removed, the deletion is committed
   * synchronously, and only a landed commit lets the parked bytes go. A
   * refused commit renames the folder back, so a failed delete leaves the
   * plugin exactly as it was — never half-gone on disk while origin still
   * carries it.
   *
   * Serialised on the same slug-keyed lock creations use, so a delete can
   * never interleave with a re-creation of the same name (the key derives
   * from the name, so both spell it identically).
   */
  async deletePlugin(user: AuthUser, listed: string): Promise<void> {
    // Segments only: nothing that could climb out, and no backslash — `/` is
    // the one separator the repository speaks. Validated AS GIVEN, never
    // trimmed first: a folder spelled with a leading or trailing space names
    // no folder the catalog handed out. Every segment must be a name the
    // filesystem carries (`validateFilename`) and none may be dot-prefixed
    // (a parked delete, invisible to every scanner).
    if (!listed || listed.split('/').some((s) => validateFilename(s) !== null || s.startsWith('.'))) {
      throw new PluginProvisionError('A plugin needs a name.', 422);
    }
    const place = this.placeOf(listed);
    const segments = place.folder.split('/');
    if (place.folder === '' || isPersonalPluginDir(place.folder, this.kb.layout) || segments.some(isPersonalPluginFolder)) {
      // A space is not a plugin, and personal folders are not plugins (the
      // catalog never lists them): nobody deletes somebody's private shelf
      // through the plugin door.
      throw new PluginProvisionError('Unknown plugin', 404);
    }
    const { wsId } = place;
    const wsDir = await this.workspaceService.getWorkspacePath(wsId);
    const folderDir = path.join(wsDir, this.kbDirName, ...segments);
    // Locked on the plugin's IDENTITY — the same key a creation of that name
    // takes — not on a slug of the folder path, which for a nested plugin is a
    // different string and would let a creation of the same identity run
    // inside the delete's window. The identity is DISCOVERY's answer, in
    // either file shape (a bundle's name as much as a manifest's), so delete
    // and create can never key on two spellings of one plugin; a hole in
    // discovery refuses, as it does for creation. A folder discovery does not
    // list (no manifest at all) locks on its own slug — nothing else can
    // claim that identity either.
    const identity = await this.discoveredIdentity(place, segments[segments.length - 1]!);
    return this.creations.run(`plugin:${identity}`, async () => {
      // Exact spelling of EVERY component — the catalog hands the route the
      // on-disk spelling, so a mismatch means the plugin is gone (or was
      // never there). Checked against directory listings, never `stat`: on a
      // case-insensitive filesystem a stale spelling would stat a replacement
      // plugin at the same location and park THAT.
      if (!(await this.exactFolderExists(place, place.folder))) {
        throw new PluginProvisionError('Unknown plugin', 404);
      }

      // Dot-prefixed ⇒ invisible to the plugin scanner and the collision
      // check for the whole window the commit is in flight. UNIQUE, so the
      // park never lands on — and never removes — a path that was already
      // there: a sibling somebody named that way, or the residue of a run
      // that crashed mid-delete (which stays, invisible, for a person to
      // clear; a delete must never destroy anything but the plugin it names).
      // FIXED LENGTH: the plugin's own name is not part of it, so a name near
      // the filesystem's component limit parks as well as a short one.
      await this.removeFolder(user, place, folderDir);
    });
  }

  /**
   * Remove the folder of `place` in ONE commit, with its rules. The folder
   * is parked (renamed to a dot-prefixed sibling the scanners ignore), the
   * deletion is committed, and only a landed commit lets the parked bytes
   * go: a refused commit puts the folder back as it was.
   */
  private async removeFolder(user: AuthUser, place: Place, folderDir: string): Promise<void> {
    const { wsId } = place;
    const parkedDir = path.join(path.dirname(folderDir), `.deleting-${randomUUID()}`);
    await fs.rename(folderDir, parkedDir);
    try {
      // Inline and `systemAuthorized`: the caller has already authorized
      // the removal, so the per-user push gate is skipped for exactly this
      // commit. `commitFile` is path-scoped (`git add -- <path>`), and a
      // folder path stages every deletion under it: one commit.
      await this.commits.runPendingCommit(wsId, place.branch, `${this.kbDirName}/${place.folder}`, user, { systemAuthorized: true });
    } catch (err) {
      // The commit did not land: put the folder back, so a failed removal
      // is a no-op rather than a folder that exists at origin but not here.
      try {
        await fs.rename(parkedDir, folderDir);
      } catch {
        /* the park survives for the next attempt — better than masking the real error */
      }
      throw err;
    }
    await fs.rm(parkedDir, { recursive: true, force: true }).catch(() => {});
    // The folder is gone, and so are its rules. A folder with rules keeps
    // its node, so without this one made there later would start with the
    // old one's members.
    await this.clearRulesOf(wsId, user, place.folder);
    this.events?.emit({ kind: 'fs-tree-changed', workspaceId: wsId, branch: place.branch });
  }

  /**
   * Move what a person kept in their old personal folder of `app` into
   * their personal space (D121): the personal plugin below the plugins
   * root (`personal/<leaf>`, or a `personal-<id>` folder from before that),
   * or the personal knowledge folder. Each text file is handed to `into` by
   * its path inside the folder, and the folder is then removed in one commit.
   *
   * ALL OR NOTHING. A folder holding something a personal space cannot keep
   * (a file that is not text, or an `mcp.json`: a personal space has no MCP
   * servers) is left exactly as it is, and goes on working where it is; the
   * answer names what was in the way. The folder's own `access.md` and a
   * plugin manifest are not content and do not go along.
   *
   * Null when the person has no such folder, or the deployment has no place
   * for one (a deployment that started with spaces never had any).
   */
  async moveOldPersonalFolder(
    user: AuthUser,
    app: 'knowledge' | 'skills',
    into: (path: string, content: string) => Promise<void>,
  ): Promise<{ from: string; moved: number; inTheWay: string[] } | null> {
    let place: Place;
    try {
      place = await this.oldPersonalPlace(user, app);
    } catch (err) {
      // No space shows the old folders' root: there is nothing to look in.
      if (err instanceof PluginProvisionError && (err.status === 404 || err.status === 422)) return null;
      throw err;
    }
    const folderDir = path.join(await this.workspaceService.getWorkspacePath(place.wsId), this.kbDirName, ...place.folder.split('/'));
    const names = await fs.readdir(folderDir, { recursive: true, withFileTypes: true }).catch(() => null);
    if (names === null) return null;
    const files: Array<{ path: string; content: string }> = [];
    const inTheWay: string[] = [];
    for (const entry of names) {
      if (!entry.isFile()) continue;
      const rel = path.relative(folderDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
      if (rel.split('/').some((segment) => segment.startsWith('.'))) continue;
      if (rel === 'access.md' || rel === PLUGIN_MANIFEST_FILE) continue;
      const text = entry.name === 'mcp.json' ? null : utf8Text(await fs.readFile(path.join(entry.parentPath, entry.name)));
      if (text === null) inTheWay.push(rel);
      else files.push({ path: rel, content: text });
    }
    if (inTheWay.length > 0) return { from: place.listed, moved: 0, inTheWay };
    for (const file of files) await into(file.path, file.content);
    await this.removeFolder(user, place, folderDir);
    return { from: place.listed, moved: files.length, inTheWay: [] };
  }

  /** Where the person's old personal folder of `app` is. Throws 404 when they have none. */
  private async oldPersonalPlace(user: AuthUser, app: 'knowledge' | 'skills'): Promise<Place> {
    if (app === 'knowledge') {
      const found = await this.findOwnKnowledgeFolder(this.kb.layout.knowledgeBaseDir, user);
      if (found === null) throw new PluginProvisionError('No personal folder', 404);
      return this.anyPlace(found);
    }
    const root = this.placeOf(this.pluginsRoot);
    const before = personalPluginFolderName(user.id);
    const leaf = (await this.findPersonalFolder(root, user)) ?? ((await this.exactFolderExists(root, `${root.folder}/${before}`)) ? before : null);
    if (leaf === null) throw new PluginProvisionError('No personal plugin', 404);
    return { ...root, folder: `${root.folder}/${leaf}`, listed: `${root.listed}/${leaf}` };
  }

  /** Take every rule off the repo-relative `folder` and off what is below it. */
  private async clearRulesOf(wsId: string, user: AuthUser, folder: string): Promise<void> {
    const space = spaceHolding(this.spaces(), repositoryKeyOfWorkspaceId(wsId), folder);
    if (!space) return;
    const inSpace = (repoRel: string): string => (space.folder === '' ? repoRel : repoRel.slice(space.folder.length + 1));
    const ruled = [folder, ...(await this.accessControl.rulesUnder(wsId, folder)).map((declared) => declared.governs)];
    const { nodeIds } = await this.rules.write({ userId: user.id }, async (writer) => {
      for (const path of new Set(ruled)) await writer.clear({ spaceId: space.id, path: inSpace(path) });
    });
    if (nodeIds.length > 0) this.accessControl.rulesChanged(nodeIds);
  }

  /**
   * Whether the repository folder `folder` of `place`'s workspace exists with
   * every component spelled exactly as on disk — by listing each level, which
   * is the one question a case-insensitive filesystem answers honestly.
   */
  private async exactFolderExists(place: Place, folder: string): Promise<boolean> {
    let dir = path.join(await this.workspaceService.getWorkspacePath(place.wsId), this.kbDirName);
    let rel = '';
    for (const segment of folder === '' ? [] : folder.split('/')) {
      const entries = await listDirOrIncomplete(this.disk, dir, rel);
      if (!entries?.some((e) => e.isDirectory() && e.name === segment)) return false;
      dir = path.join(dir, segment);
      rel = rel === '' ? segment : `${rel}/${segment}`;
    }
    return true;
  }

  /** The taken name (in its on-disk casing) colliding with `name` in the folder `parent`, or null. */
  private async existingFolder(name: string, parent: Place): Promise<string | null> {
    const wsDir = await this.workspaceService.getWorkspacePath(parent.wsId);
    const children = await listDirOrIncomplete(this.disk, path.join(wsDir, this.kbDirName, ...parent.folder.split('/')), parent.folder);
    if (!children) return null;
    const lower = name.toLowerCase();
    return children.find((c) => c.name.toLowerCase() === lower)?.name ?? null;
  }

  /**
   * What the plugin at `folder` is ALREADY called, its `name` and its
   * `displayName`, read from its manifest by the shared rules discovery uses
   * (`pluginIdentityOf`, `pluginDisplayNameOf`). `fallback` (the folder's
   * leaf) stands in only where the manifest says nothing usable: no manifest
   * yet (a folder mid-creation), a `plugin.json` that is not an object, a
   * `name` that is not an identifier.
   *
   * An ensure that found the folder already there answers with the FILE's
   * answer, never the folder's spelling wherever the manifest names it, and
   * an idempotent call whose second answer differed from its first would
   * be this service telling the caller a plugin had been renamed.
   */
  private async persistedNames(place: Place, fallback: string): Promise<{ name: string; displayName: string }> {
    const wsDir = await this.workspaceService.getWorkspacePath(place.wsId);
    const manifest = await this.disk.readJsonObject(path.join(wsDir, this.kbDirName, ...place.folder.split('/'), PLUGIN_MANIFEST_FILE));
    return { name: pluginIdentityOf(manifest, fallback), displayName: pluginDisplayNameOf(manifest) || fallback };
  }

  /**
   * The identity discovery gives the plugin at `place`, or the folder's own
   * slug when it lists none there. ONE rule for every write provisioning
   * makes — create, delete — as for the rename: no write over a discovery
   * with a hole in it, whether or not the hole is where this plugin lives.
   * An operation that parks and commits against an identity set it could
   * not fully see is the class of mistake the rule exists to make impossible.
   */
  private async discoveredIdentity(place: Place, leaf: string): Promise<string> {
    const { plugins, unreadable } = await this.discoveredAt(place.wsId);
    if (unreadable.length > 0) throw incompleteDiscovery(unreadable);
    const found = plugins.find((p) => p.folder === place.folder);
    // The lock key is the SLUG — what the marketplace publishes and what a
    // creation of the name locks on — so a bundle declaring "Sales Team"
    // and a creation of `sales-team` take one lock. Not listed and nothing
    // unreadable: no manifest, no bundle — the folder is its own identity.
    return pluginManifestName(found ? found.name : leaf);
  }

  /** The plugins of every Skills & Tools space, read on their default branches. Paths are from each repository's root. */
  private async discoveredSpaces(): Promise<SpacePlugins[]> {
    const { found, complete } = await discoverInSpaces({ source: this.source, workspace: this.workspaceService, places: this.places });
    if (!complete) throw incompleteDiscovery(['a space']);
    return found;
  }

  /** One discovery of the Skills & Tools spaces kept in the repository of `wsId`, as one answer. */
  private async discoveredAt(wsId: string): Promise<Discovery> {
    const merged: Discovery = { plugins: [], warnings: [], unreadable: [], claimed: [] };
    for (const { tree, discovery } of await this.discoveredSpaces()) {
      if (tree.wsId !== wsId) continue;
      merged.plugins.push(...discovery.plugins);
      merged.warnings.push(...discovery.warnings);
      merged.unreadable.push(...discovery.unreadable);
      merged.claimed.push(...discovery.claimed);
    }
    return merged;
  }

  /**
   * An existing plugin — at ANY depth, in either file shape — whose identity
   * folds to the same slug as `name`'s, as its repo-relative folder; or null.
   * Discovery's answer, so creation and every catalog agree on what is taken:
   * a nested plugin claims its identity as fully as a top-level one, and a
   * parked delete (dot-prefixed, invisible to the walk) claims nothing.
   * Personal folders count — they publish a plugin.json like any plugin
   * (though the reservation above means a named plugin never reaches this
   * check with a personal slug). A loose file at the root is not a plugin.
   *
   * Refuses on a HOLE: a listing that could not see part of the tree cannot
   * prove a name free.
   */
  async pluginNamed(name: string): Promise<string | null> {
    const slug = pluginManifestName(name);
    for (const { space, discovery } of await this.discoveredSpaces()) {
      if (discovery.unreadable.length > 0) throw incompleteDiscovery(discovery.unreadable);
      const twin = discovery.plugins.find((p) => pluginManifestName(p.name) === slug);
      if (twin) return space.outward(twin.folder);
    }
    return null;
  }

  /**
   * Make the folder at `place`: its node and rules, then its first file (the
   * manifest `leaf` names for a plugin; a placeholder for a folder that is no
   * plugin, a personal knowledge folder), committed.
   */
  private async provision(user: AuthUser, place: Place, shape: FolderShape, leaf: string | null): Promise<void> {
    const { wsId, folder } = place;
    const folderPath = `${this.kbDirName}/${folder}`;
    const firstFile = leaf !== null ? PLUGIN_MANIFEST_FILE : '.gitkeep';
    const space = spaceHolding(this.spaces(), repositoryKeyOfWorkspaceId(wsId), folder);
    if (!space) throw new PluginProvisionError(`"${folder}" is in no space, so nothing can be made there.`, 422);
    const at = { spaceId: space.id, path: space.folder === '' ? folder : folder.slice(space.folder.length + 1) };
    // A folder that has rules already is somebody's, whatever files it
    // holds. Nothing is written into it and no rule is added to it: the
    // creator would become an owner beside whoever the rules name.
    const above = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
    if ((await this.accessControl.rulesUnder(wsId, above)).some((ruled) => ruled.source === 'folder' && ruled.governs === folder)) {
      throw new PluginProvisionError(`A plugin named "${folder}" already exists.`, 409);
    }
    try {
      // Exclusive create: the filesystem decides a race for one name, not
      // the existence check above, which may be stale.
      await this.workspaceService.writeFile(wsId, `${folderPath}/${firstFile}`, leaf !== null ? renderPluginManifest(leaf) : '', {
        failIfExists: true,
      });
    } catch (err) {
      if ((err as { status?: number }).status === 409) {
        throw new PluginProvisionError(`A plugin named "${folder}" already exists.`, 409);
      }
      throw err;
    }
    try {
      // The rules before the commit: the creator's next write, and the push
      // gate of this very commit's successors, find them there.
      const { value: seeded, nodeIds } = await this.rules.write({ userId: user.id }, (writer) => seedFolderRules(writer, at, user, shape));
      if (!seeded) throw new PluginProvisionError(`A plugin named "${shape.plugin}" already exists.`, 409);
      this.accessControl.rulesChanged(nodeIds);
      // `systemAuthorized`: the endpoint has already authorized the write
      // (any signed-in user, unused name, exclusive create), so the per-user
      // push gate is skipped for exactly this commit.
      await this.commits.runPendingCommit(wsId, place.branch, folderPath, user, { systemAuthorized: true });
    } catch (err) {
      // The commit did not land: take the file back off the disk and the
      // rules off the folder, best-effort, so a retry does not find a
      // half-made plugin. Only our file and, when that leaves it empty, the
      // folder; never recursive.
      try {
        const wsDir = await this.workspaceService.getWorkspacePath(wsId);
        const folderDir = path.join(wsDir, this.kbDirName, ...folder.split('/'));
        await fs.rm(path.join(folderDir, firstFile), { force: true });
        await fs.rmdir(folderDir).catch(() => {});
        const { nodeIds } = await this.rules.write({ userId: user.id }, (writer) => writer.clear(at));
        this.accessControl.rulesChanged(nodeIds);
      } catch {
        /* leave it for the next attempt: better than masking the real error */
      }
      throw err;
    }
    this.events?.emit({ kind: 'fs-tree-changed', workspaceId: wsId, branch: place.branch });
  }
}

/** What a new folder is: the plugin it is (null for a folder that is none), and whether it is kept private. */
export interface FolderShape {
  readonly plugin: string | null;
  readonly isPrivate: boolean;
}

/**
 * The rules a folder made by someone starts with, on its node, made when it
 * is not there yet: its creator reads, writes and owns it. A private folder
 * also denies read to everyone, so a grant to everyone on a folder above
 * cannot open it; the owner is named directly, which outranks the denial,
 * and nobody else is named, not even Admin. A plugin gets its three
 * permission groups. False when another folder is that plugin already.
 *
 * Exported for the one other door that brings a plugin into being, a starter
 * pack (`modules/onboarding`).
 */
export async function seedFolderRules(
  writer: RuleWriter,
  at: { readonly spaceId: string; readonly path: string },
  creator: Creator,
  shape: FolderShape,
): Promise<boolean> {
  await writer.reserveFolder(at.spaceId, at.path);
  if (shape.plugin !== null && !(await writer.setPlugin(at, shape.plugin))) return false;
  const principal = validatePrincipal(creatorPrincipal(creator));
  if (principal.kind !== 'user') return false;
  const words = (['read', 'write', 'owner'] as const).map((verb) => ({ verb, deny: false }));
  await writer.edit({
    target: at,
    principal: { kind: 'person', email: principal.email, displayName: principal.displayName },
    next: () => words,
    action: 'create',
  });
  if (shape.isPrivate) {
    await writer.edit({ target: at, principal: { kind: 'everyone' }, next: () => [{ verb: 'read', deny: true }], action: 'create', verb: 'read' });
  }
  return true;
}
