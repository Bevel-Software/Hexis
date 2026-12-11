/**
 * Plugin provisioning — the ONE privileged door for bringing a `Plugins/<name>/`
 * folder into existence, and (via {@link PluginProvisionService.deletePlugin})
 * for taking one back out of it.
 *
 * Creating a plugin is the single operation the access model cannot govern
 * from inside: the folder that will carry the rules does not exist yet, and
 * the root's own rule (`write: Admin`) says no. The old answer was a
 * carve-out inside the generic write gate — every write path could claim an
 * unused name under `Plugins/`, and the gate had to re-derive "is this that
 * one blessed case?" on every check. This service replaces that: the generic
 * gate is uniformly strict again, and the privilege lives here, named,
 * behind its own endpoint.
 *
 * What a provision IS: one exclusive write of the new folder's `access.md`
 * (flag `wx`, so two concurrent creators race for the fs, not for the
 * overwrite), then one SYNCHRONOUS commit+push. Synchronous on purpose — the
 * write gate reads rules at HEAD, so a creation whose access.md were still
 * sitting in the async commit queue would 403 the very next thing its
 * creator does (writing the first skill into it).
 *
 * Two shapes, two templates:
 *
 *   - A NAMED plugin: discoverable by design. The access.md's own frontmatter
 *     reads `everyone` — anyone may open the FILE, see the plugin listed, and
 *     ask to join — while the BODY (the folder's actual rules) names only
 *     the creator under read, write and owner.
 *   - A PERSONAL folder (`<root>/personal/<email part>-<id>`): private by
 *     design, in both blocks. The frontmatter denies `everyone` and names
 *     only the owner, so nobody else can even see it exists; the body says the
 *     same of the folder. Created lazily (ensure semantics), and found by the
 *     owner's id. Two roots have one: the plugins root (the person's skills
 *     and tools, with a manifest) and the knowledge root (their private
 *     knowledge, nothing seeded but the rules). One door serves both.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isAbsence, type IFsProbe } from '../../shared/fs.contract.js';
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
import { creatorPrincipal, keepsFolderTo, namesOwner, spliceGrant } from '../access-model/index.js';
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

/** The one shape every provisioning answer has: the folder in both spellings, and where its skills go. */
function provisioned(
  pluginsDir: string,
  folder: string,
  name: string,
  displayName: string,
  created: boolean,
): ProvisionedPlugin {
  const path = `${pluginsDir}/${folder}`;
  return { folder, path, skillsDir: `${path}/${PLUGIN_SKILLS_DIR}`, name, displayName, created };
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
    /** Hears of what a failed commit takes back off the disk (a landed commit is reported by the git layer). */
    private readonly accessControl: Pick<IAccessControl, 'filesChanged' | 'invalidate'>,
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

  /** The plugins root's name, read per use: a deployment may rename it from the setup screen. */
  private get pluginsRoot(): string {
    return this.kb.layout.pluginsDir;
  }

  /**
   * Create `Plugins/<name>/` — or `Plugins/<parent>/<name>/` — for `user`.
   * Throws `PluginProvisionError` 422 on a name the filesystem or the model
   * cannot carry, 409 when the name is taken (case-insensitively — the
   * workspaces live on case-insensitive filesystems too, where `GTM` and
   * `gtm` are one folder), 404 when `parent` names no folder.
   *
   * `parent` is a GROUPING folder below the plugins root (`Teams`,
   * `Teams/EU`): it must exist, and it must not be a plugin or sit inside
   * one — discovery claims a plugin's whole subtree, so a plugin made there
   * would be invisible to every catalog. The identity checks are the same at
   * any depth: a nested plugin claims its slug as fully as a top-level one.
   */
  async createPlugin(user: AuthUser, rawName: string, rawParent?: string): Promise<ProvisionedPlugin> {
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
    const parent = await this.resolveParent(rawParent);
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
      const slugTwin = await this.manifestNameTwin(name);
      if (slugTwin !== null) {
        throw new PluginProvisionError(
          `"${name}" and the existing plugin "${slugTwin}" would share the manifest name ` +
            `"${pluginManifestName(name)}" — pick a more distinct name.`,
          409,
        );
      }
      const folder = parent ? `${parent}/${name}` : name;
      // `name` is the creator's own spelling, trimmed — the folder's leaf AND
      // the display name persisted for it, whether or not it equals either.
      await this.provision(user, `${this.pluginsRoot}/${folder}`, pluginAccessMd(user), name);
      return provisioned(this.pluginsRoot, folder, pluginManifestName(name), name, true);
    });
  }

  /**
   * The grouping folder a creation goes into, as its path below the plugins
   * root — `''` for the root itself. Validated AS GIVEN, segment by segment,
   * with the one rule every path here obeys (`validateFilename`, no
   * dot-prefix); it must exist with every component spelled as on disk; and
   * it must be a GROUPING folder — not a personal space, not a plugin, not
   * inside one, since discovery claims a plugin's subtree and a plugin made
   * there would be listed nowhere. A hole in discovery refuses, as for every
   * other provisioning write.
   */
  private async resolveParent(rawParent: string | undefined): Promise<string> {
    if (rawParent === undefined || rawParent === '') return '';
    const segments = rawParent.split('/');
    if (segments.some((s) => validateFilename(s) !== null || s.startsWith('.'))) {
      throw new PluginProvisionError(`"${rawParent}" is not a folder name the knowledge base can carry.`, 422);
    }
    const rel = `${this.pluginsRoot}/${rawParent}`;
    // The personal namespace is the FIRST segment below the root — the same
    // structural rule as `isPersonalPluginDir`, applied to the parent and
    // everything under it. A `personal-*` folder there is a personal space
    // whether it was provisioned yet or not: the prefix is reserved at that
    // depth (creation refuses the slug, rename refuses the name).
    if (isPersonalPluginFolder(segments[0]!)) {
      throw new PluginProvisionError('A plugin cannot be made inside a personal space.', 422);
    }
    const wsId = await this.readyWorkspaceId();
    const wsDir = await this.workspaceService.getWorkspacePath(wsId);
    if (!(await this.exactFolderExists(path.join(wsDir, this.kbDirName, this.pluginsRoot), segments))) {
      throw new PluginProvisionError(`There is no folder "${rawParent}" under ${this.pluginsRoot}/.`, 404);
    }
    // Judged against every folder discovery CLAIMS, not only the plugins it
    // lists: a twin skipped for its slug still owns its subtree, and a
    // plugin made in there would be listed by no catalog.
    const { claimed, unreadable } = await this.discovered();
    if (unreadable.length > 0) throw incompleteDiscovery(unreadable);
    const inside = claimed.find((c) => rel === c || rel.startsWith(`${c}/`));
    if (inside) {
      throw new PluginProvisionError(
        `"${rawParent}" is inside the plugin at ${inside} — a plugin cannot hold another plugin.`,
        422,
      );
    }
    return rawParent;
  }

  /**
   * Ensure the caller's personal plugin exists — idempotent, found by the
   * stable user id. Looked for at `<plugins root>/personal/<email part>-<id>`
   * first and at the legacy `<plugins root>/personal-<id>` second (a folder
   * the start-up move could not move keeps working where it is); made at the
   * first. Returns `created: false` when it is already there, and with it
   * the `name` and `displayName` the existing manifest carries (see
   * {@link persistedNames}): the answer is what the file says when the call
   * reads it, so a repeated call with no edit in between answers as the call
   * that made the folder did.
   *
   * The manifest of a new one carries the identifier `personal-<id>`, as a
   * personal plugin's always has: the folder is where it lives, the
   * identifier is what grants and URLs spell, and a move changes only the
   * first. When the plugins root already holds a PLUGIN named `personal`
   * (the move refused for that reason), a new personal plugin is made at the
   * legacy path, where it works, rather than inside that plugin, where
   * discovery would count it as part of somebody else's.
   */
  async ensurePersonalPlugin(user: AuthUser): Promise<ProvisionedPlugin> {
    const identity = personalPluginFolderName(user.id);
    return this.creations.run(`plugin:${pluginManifestName(identity)}`, async () => {
      const legacy = `${this.pluginsRoot}/${identity}`;
      const found = (await this.findPersonalFolder(this.pluginsRoot, user)) ?? (await this.exactRepoFolder(legacy));
      const target = found ?? (await this.newPersonalPluginPath(user, legacy));
      const folder = target.slice(this.pluginsRoot.length + 1);
      const alreadyThere = async (): Promise<ProvisionedPlugin> => {
        const { name, displayName } = await this.persistedNames(folder, identity);
        return provisioned(this.pluginsRoot, folder, name, displayName, false);
      };
      if (found !== null) return alreadyThere();
      try {
        await this.provision(user, target, personalAccessMd(user), identity);
      } catch (err) {
        // ENSURE semantics even under a race the lock cannot see (another
        // process, a checkout that appeared between check and write): the
        // folder existing is this method's success case, never its error.
        if (err instanceof PluginProvisionError && err.status === 409) return alreadyThere();
        throw err;
      }
      return provisioned(this.pluginsRoot, folder, pluginManifestName(identity), identity, true);
    });
  }

  /**
   * Ensure the caller's personal KNOWLEDGE folder exists:
   * `<knowledge root>/personal/<email part>-<id>/`, holding nothing but its
   * private `access.md` when made. The same door as the personal plugin —
   * one lock per person, one exclusive write, one synchronous commit — minus
   * the manifest, which only a plugin has. A `personal` folder the knowledge
   * base already had is the parent; its own files are not touched.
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
      for (let n = 1; n <= PERSONAL_FOLDER_CANDIDATES; n++) {
        // A folder at the name with no rules of its own gets the private ones
        // here, before anything of the owner's goes in.
        const target = personalFolderPath(root, user, n);
        try {
          await this.provision(user, target, personalAccessMd(user), null);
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
   * ({@link namesOwner}); a folder holding the id under somebody else's
   * rules, or under none, is not a candidate, so its existence is never
   * told. The one found is handed over only when its rules keep it to the
   * caller alone ({@link keepsFolderTo}): private, and naming no second
   * person. One that does not is theirs to put right (they own it), and is
   * refused by name with what is wrong, never used as private.
   */
  private async findOwnKnowledgeFolder(root: string, user: AuthUser): Promise<string | null> {
    const wsDir = await this.workspaceService.getWorkspacePath(await this.readyWorkspaceId());
    const parentRel = `${root}/${PERSONAL_DIR}`;
    const parentDir = path.join(wsDir, this.kbDirName, root, PERSONAL_DIR);
    const entries = await listDirOrIncomplete(this.disk, parentDir, parentRel);
    const owned: { leaf: string; rules: string }[] = [];
    for (const e of entries ?? []) {
      if (!e.isDirectory() || !personalLeafHoldsId(e.name, user.id)) continue;
      const rules = await this.disk.readTextFile(path.join(parentDir, e.name, 'access.md')).catch((err: unknown) => {
        if (isAbsence(err)) return '';
        throw err;
      });
      if (namesOwner(rules, `${parentRel}/${e.name}/access.md`, user.email)) owned.push({ leaf: e.name, rules });
    }
    if (owned.length === 0) return null;
    if (owned.length > 1) {
      throw new PluginProvisionError(
        `More than one folder under ${parentRel}/ names you its owner (${owned.map((o) => o.leaf).join(', ')}). Keep one and remove the others, then ask again.`,
        409,
      );
    }
    const { leaf, rules } = owned[0]!;
    if (!keepsFolderTo(rules, `${parentRel}/${leaf}/access.md`, user.email)) {
      throw new PluginProvisionError(
        `${parentRel}/${leaf}/ names you its owner, but its rules do not keep it private to you alone, so it was not used as your personal folder. ` +
          'Change its access file so that read denies everyone and nobody but you is named, then ask again.',
        409,
      );
    }
    return `${parentRel}/${leaf}`;
  }

  /**
   * The repo-relative personal PLUGIN folder below `<root>/personal/` that
   * belongs to `user`, or null. Found by the id ({@link personalLeafHoldsId}),
   * never by the email part. Two leaves can hold the same id only when ids
   * are not UUIDs and one is the other's tail (`a-b-7`, `b-7`); then the one
   * whose rules grant the user `owner` decides ({@link namesOwner}), and a
   * tie is refused, naming none of them, rather than guessed.
   */
  private async findPersonalFolder(root: string, user: AuthUser): Promise<string | null> {
    const wsDir = await this.workspaceService.getWorkspacePath(await this.readyWorkspaceId());
    const parentRel = `${root}/${PERSONAL_DIR}`;
    const parentDir = path.join(wsDir, this.kbDirName, root, PERSONAL_DIR);
    // Absent: nobody has a folder here yet. Unreadable: refused as incomplete,
    // never read as "absent" — that would make a second folder for someone.
    const entries = await listDirOrIncomplete(this.disk, parentDir, parentRel);
    const rulesOf = (leaf: string) =>
      this.disk.readTextFile(path.join(parentDir, leaf, 'access.md')).catch((err: unknown) => {
        if (isAbsence(err)) return '';
        throw err;
      });
    const leaves = (entries ?? []).filter((e) => e.isDirectory() && personalLeafHoldsId(e.name, user.id)).map((e) => e.name);
    let leaf = leaves[0];
    if (leaves.length > 1) {
      const named: string[] = [];
      for (const l of leaves) {
        if (namesOwner(await rulesOf(l), `${parentRel}/${l}/access.md`, user.email)) named.push(l);
      }
      // No folder names: the other candidates are other people's, and the
      // caller may not learn that they exist.
      if (named.length !== 1) {
        throw new PluginProvisionError(
          `More than one folder under ${parentRel}/ could be yours. Ask an admin to remove the one that is not.`,
          409,
        );
      }
      leaf = named[0];
    }
    return leaf === undefined ? null : `${parentRel}/${leaf}`;
  }

  /** `relFolder` (repo-relative) when it is a folder spelled exactly so on disk, else null. */
  private async exactRepoFolder(relFolder: string): Promise<string | null> {
    const wsDir = await this.workspaceService.getWorkspacePath(await this.readyWorkspaceId());
    const [root, ...segments] = relFolder.split('/');
    return (await this.exactFolderExists(path.join(wsDir, this.kbDirName, root!), segments)) ? relFolder : null;
  }

  /**
   * Where a NEW personal plugin of `user` goes: the shared layout, unless a
   * plugin already claims `<plugins root>/personal` — then `legacy`, where
   * discovery reads it as the person's own and not as part of that plugin.
   */
  private async newPersonalPluginPath(user: AuthUser, legacy: string): Promise<string> {
    const { claimed, unreadable } = await this.discovered();
    if (unreadable.length > 0) throw incompleteDiscovery(unreadable);
    const parent = `${this.pluginsRoot}/${PERSONAL_DIR}`;
    return claimed.some((c) => c.toLowerCase() === parent.toLowerCase()) ? legacy : personalFolderPath(this.pluginsRoot, user);
  }

  /**
   * Delete `Plugins/<name>/` — the whole folder, its skills and tools
   * included, in ONE commit. MECHANISM only: the route owns the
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
  async deletePlugin(user: AuthUser, rawFolder: string): Promise<void> {
    // The folder's path BELOW the plugins root — `GTM`, or `teams/deep` for a
    // plugin nested where discovery found it. Segments only: nothing that
    // could climb out of the root, and no backslash — `/` is the one
    // separator the repository speaks, and a `\` would read as a second one
    // on Windows and as a name character everywhere else.
    // Validated AS GIVEN, never trimmed first: a folder spelled with a
    // leading or trailing space names no folder the catalog handed out, and
    // trimming it would delete a different one. (`validateFilename` refuses
    // the whitespace.)
    const name = rawFolder;
    const segments = name.split('/');
    // Every segment must be a name the filesystem carries (the ONE rule
    // creation applies, `validateFilename`: no control characters, no `\`,
    // no `.`/`..`, no reserved names) and none may be dot-prefixed (a parked
    // delete, invisible to every scanner) — refused here as a 422, never
    // discovered by the fs layer as a 500.
    if (!name || segments.some((s) => validateFilename(s) !== null || s.startsWith('.'))) {
      throw new PluginProvisionError('A plugin needs a name.', 422);
    }
    if (isPersonalPluginFolder(segments[0]!)) {
      // Personal folders are not plugins (the catalog never lists them), and
      // nobody deletes somebody's private shelf through the plugin door —
      // nor the `personal` folder holding everyone's.
      throw new PluginProvisionError('Unknown plugin', 404);
    }
    const wsId = await this.readyWorkspaceId();
    const wsDir = await this.workspaceService.getWorkspacePath(wsId);
    const pluginsDir = path.join(wsDir, this.kbDirName, this.pluginsRoot);
    const folderDir = path.join(pluginsDir, ...segments);
    // Locked on the plugin's IDENTITY — the same key a creation of that name
    // takes — not on a slug of the folder path, which for a nested plugin is a
    // different string and would let a creation of the same identity run
    // inside the delete's window. The identity is DISCOVERY's answer, in
    // either file shape (a bundle's name as much as a manifest's), so delete
    // and create can never key on two spellings of one plugin; a hole in
    // discovery refuses, as it does for creation. A folder discovery does not
    // list (no manifest at all) locks on its own slug — nothing else can
    // claim that identity either.
    const identity = await this.discoveredIdentity(`${this.pluginsRoot}/${name}`, segments[segments.length - 1]!);
    return this.creations.run(`plugin:${identity}`, async () => {
      // Exact spelling of EVERY component — the catalog hands the route the
      // on-disk spelling, so a mismatch means the plugin is gone (or was
      // never there). Checked against directory listings, never `stat`: on a
      // case-insensitive filesystem a stale spelling would stat a replacement
      // plugin at the same location and park THAT.
      if (!(await this.exactFolderExists(pluginsDir, segments))) {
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
      const parkedDir = path.join(path.dirname(folderDir), `.deleting-${randomUUID()}`);
      await fs.rename(folderDir, parkedDir);
      try {
        // Inline and `systemAuthorized`, for `provision`'s reasons in
        // reverse: the gate reads rules at HEAD, and the endpoint has
        // already authorized the delete (owner verdict), so the per-user
        // push gate — which would re-read an access.md this very commit
        // removes — is skipped for exactly this commit. `commitFile` is
        // path-scoped (`git add -- <path>`), and a folder path stages every
        // deletion under it: one commit, one removed plugin.
        await this.commits.runPendingCommit(
          wsId,
          this.kb.defaultBranch,
          `${this.kbDirName}/${this.pluginsRoot}/${name}`,
          user,
          { systemAuthorized: true },
        );
      } catch (err) {
        // The commit did not land: put the folder back, so a failed delete
        // is a no-op rather than a plugin that exists at origin but not here.
        try {
          await fs.rename(parkedDir, folderDir);
        } catch {
          /* the park survives for the next attempt — better than masking the real error */
        }
        // Bytes taken back are a change like any other. Which rule files the
        // folder brought back is not known without listing it, and a model
        // built while it was parked holds none of them: the branch's model is
        // built again on its next question.
        this.accessControl.invalidate(wsId);
        throw err;
      }
      await fs.rm(parkedDir, { recursive: true, force: true }).catch(() => {});
      // The folder's rules left the access model with the commit, which the
      // git layer reports path by path.
      this.events?.emit({ kind: 'fs-tree-changed', workspaceId: wsId, branch: this.kb.defaultBranch });
    });
  }

  /**
   * Whether `segments` names a directory below `root` with every component
   * spelled exactly as on disk — by listing each level, which is the one
   * question a case-insensitive filesystem answers honestly.
   */
  private async exactFolderExists(root: string, segments: string[]): Promise<boolean> {
    let dir = root;
    let rel = this.pluginsRoot;
    for (const segment of segments) {
      const entries = await listDirOrIncomplete(this.disk, dir, rel);
      if (!entries?.some((e) => e.isDirectory() && e.name === segment)) return false;
      dir = path.join(dir, segment);
      rel = `${rel}/${segment}`;
    }
    return true;
  }

  /**
   * The taken name (in its on-disk casing) colliding with `name` in `parent`
   * (`''` = the plugins root), or null.
   */
  private async existingFolder(name: string, parent = ''): Promise<string | null> {
    const wsId = await this.readyWorkspaceId();
    const wsDir = await this.workspaceService.getWorkspacePath(wsId);
    const rel = parent ? `${this.pluginsRoot}/${parent}` : this.pluginsRoot;
    // No Plugins/ root yet — nothing can collide.
    const children = await listDirOrIncomplete(this.disk, path.join(wsDir, this.kbDirName, rel), rel);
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
  private async persistedNames(folder: string, fallback: string): Promise<{ name: string; displayName: string }> {
    const wsId = await this.readyWorkspaceId();
    const wsDir = await this.workspaceService.getWorkspacePath(wsId);
    const manifest = await this.disk.readJsonObject(
      path.join(wsDir, this.kbDirName, this.pluginsRoot, ...folder.split('/'), PLUGIN_MANIFEST_FILE),
    );
    return { name: pluginIdentityOf(manifest, fallback), displayName: pluginDisplayNameOf(manifest) || fallback };
  }

  /**
   * The identity discovery gives the plugin at `folder`, or the folder's own
   * slug when it lists none there. ONE rule for every write provisioning
   * makes — create, delete — as for the rename: no write over a discovery
   * with a hole in it, whether or not the hole is where this plugin lives.
   * An operation that parks and commits against an identity set it could
   * not fully see is the class of mistake the rule exists to make impossible.
   */
  private async discoveredIdentity(folder: string, leaf: string): Promise<string> {
    const { plugins, unreadable } = await this.discovered();
    if (unreadable.length > 0) throw incompleteDiscovery(unreadable);
    const found = plugins.find((p) => p.folder === folder);
    // The lock key is the SLUG — what the marketplace publishes and what a
    // creation of the name locks on — so a bundle declaring "Sales Team"
    // and a creation of `sales-team` take one lock. Not listed and nothing
    // unreadable: no manifest, no bundle — the folder is its own identity.
    return pluginManifestName(found ? found.name : leaf);
  }

  /** One discovery over the knowledge base checkout. */
  private async discovered(): Promise<Discovery> {
    const wsId = await this.readyWorkspaceId();
    const wsDir = await this.workspaceService.getWorkspacePath(wsId);
    return this.source.discover(path.join(wsDir, this.kbDirName));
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
  private async manifestNameTwin(name: string): Promise<string | null> {
    const { plugins, unreadable } = await this.discovered();
    if (unreadable.length > 0) throw incompleteDiscovery(unreadable);
    const slug = pluginManifestName(name);
    return plugins.find((p) => pluginManifestName(p.name) === slug)?.folder ?? null;
  }

  /**
   * Seed the repo-relative `folder` with its `access.md` and, for a plugin,
   * the manifest `leaf` names (null for a folder that is no plugin, a
   * personal knowledge folder) — and commit it.
   */
  private async provision(user: AuthUser, folder: string, accessMd: string, leaf: string | null): Promise<void> {
    const wsId = await this.readyWorkspaceId();
    const folderPath = `${this.kbDirName}/${folder}`;
    const wsRelPath = `${folderPath}/access.md`;
    try {
      // Exclusive create — the fs is the arbiter of a same-name race, not
      // the (stale-able) existence check above. `access.md` stays the marker
      // that a folder is real (every scanner keys on it), so it is still the
      // file the race is decided on.
      await this.workspaceService.writeFile(wsId, wsRelPath, accessMd, { failIfExists: true });
    } catch (err) {
      if ((err as { status?: number }).status === 409) {
        throw new PluginProvisionError(`A plugin named "${folder}" already exists.`, 409);
      }
      throw err;
    }
    try {
      // The manifest is what makes the folder a PLUGIN to anything outside
      // this app, so it lands in the same commit as the access rules — and
      // INSIDE the rollback scope: a manifest write that fails must clean up
      // the access.md it would otherwise strand as a half-made plugin.
      //
      // `leaf` is the name its creator typed, trimmed — the folder's last
      // segment and, as the renderer's `displayName`, what people will see it
      // called, persisted whether or not it equals the identifier the name
      // folds to. Every door into here (the dialog's route, the
      // `create_plugin` tool, the personal-folder ensure) arrives through
      // this one write, so no two of them can derive a different name.
      if (leaf !== null) {
        await this.workspaceService.writeFile(wsId, `${folderPath}/${PLUGIN_MANIFEST_FILE}`, renderPluginManifest(leaf));
      }
      // Inline, not enqueued: the gate reads rules at HEAD, so the folder is
      // only real once this commit lands. `runPendingCommit` is the same
      // commit+push (with pull-rebase recovery) the queue worker runs.
      // `systemAuthorized`: the push gate reads access at origin, where this
      // folder does not exist yet and the root says `write: Admin` — the very
      // rule this endpoint exists to carve through. The endpoint has already
      // authorized the write (any signed-in user, unused name, exclusive
      // create), so the per-user gate is skipped for exactly this commit.
      await this.commits.runPendingCommit(wsId, this.kb.defaultBranch, folderPath, user, {
        systemAuthorized: true,
      });
    } catch (err) {
      // The commit did not land: roll the seeded file back off the disk,
      // best-effort, so a retry doesn't find a half-made plugin and report
      // "already exists" for something that never got committed. Only OUR
      // file and — when that leaves it empty — the folder; never recursive,
      // so a concurrent writer's bytes can't be collateral.
      try {
        const wsDir = await this.workspaceService.getWorkspacePath(wsId);
        const folderDir = path.join(wsDir, this.kbDirName, ...folder.split('/'));
        await fs.rm(path.join(folderDir, 'access.md'), { force: true });
        if (leaf !== null) await fs.rm(path.join(folderDir, PLUGIN_MANIFEST_FILE), { force: true });
        await fs.rmdir(folderDir).catch(() => {});
      } catch {
        /* leave it for the next attempt's wx conflict — better than masking the real error */
      }
      // Bytes taken back are a change like any other: a model built while the
      // seeded rules were on disk reads them again.
      this.accessControl.filesChanged(wsId, [`${folder}/access.md`, ...(leaf !== null ? [`${folder}/${PLUGIN_MANIFEST_FILE}`] : [])]);
      throw err;
    }
    // The folder's rules joined the access model with the commit, which the
    // git layer reports path by path, so the creator's first skill write sees them.
    this.events?.emit({ kind: 'fs-tree-changed', workspaceId: wsId, branch: this.kb.defaultBranch });
  }

  private async readyWorkspaceId(): Promise<string> {
    const ws = await this.workspaceService.getOrCreateForBranch(this.kb.defaultBranch);
    return ws.id;
  }
}

/**
 * A named plugin's access.md: discoverable file (frontmatter `read: everyone`
 * — anyone may see the plugin listed and ask to join), creator-run folder
 * (body read/write/owner name the creator). The `read: []` placeholder makes
 * the body parse as rules from the first byte, so every later splice targets
 * the body rather than the frontmatter.
 *
 * The comments are part of the template on purpose. The file is what an
 * administrator opens to widen a plugin, and the two blocks look alike: a
 * person who finds `everyone` already under the top `read:` and adds nothing
 * concludes that "everyone" does nothing. Each block says what it governs,
 * and the body says how to admit people, right where they would type it.
 * `spliceGrant` preserves comments, so every later edit keeps them.
 */
export function pluginAccessMd(creator: { name: string; email: string }): string {
  return withCreatorGrants(
    [
      '---',
      '# THIS BLOCK (the frontmatter) governs this access.md FILE only: who may',
      '# see it and who may change it. `read: everyone` here means every signed-in',
      '# person can see that the plugin exists and ask to join. It admits nobody.',
      'read:',
      '  - everyone',
      '---',
      '# THIS BLOCK (the body) governs the PLUGIN FOLDER — its skills, tools and',
      '# manifest. To admit people, add them under `read:` (use it) or `write:`',
      '# (change it): a role from roles.yaml, a group from groups.yaml, or a person',
      '# as `Name <email>`. `everyone` under `read:` HERE opens the plugin to all',
      '# signed-in users. Keep this block pure YAML; explanations go in `#` lines.',
      'read: []',
      '',
    ].join('\n'),
    creator,
  );
}

/**
 * A personal folder's access.md: PRIVATE, in both blocks. The body DENIES
 * `everyone` read outright, so a `read: everyone` an administrator later
 * adds at the repo root (the usual way to open the knowledge base up) cannot
 * open every person's private space with it, and names the owner directly,
 * which outranks the denial. The frontmatter says the same of the FILE — so
 * the folder's listing is invisible to everyone but the owner, and so the
 * file states its own privacy where a reader (and the Library's "Private"
 * mark, see `isPrivateAccessMd`) looks for it, rather than leaving it to
 * what an empty block happens to inherit. Nobody else is named — not even
 * Admin: a private space is private from the people who run the deployment
 * too. (An administrator can still write this file, through the resolver's
 * access.md rescue, and so grant themselves in; that is a visible act in
 * the history, not a default.)
 *
 * The frontmatter is also what marks the file as body-governed. Without it
 * the splicer (and the resolver) read the older single-block format, where
 * the frontmatter IS the folder's rules.
 */
export function personalAccessMd(creator: { name: string; email: string }): string {
  const seeded = withCreatorGrants(
    [
      '---',
      '# THIS BLOCK (the frontmatter) governs this access.md FILE only. Only the',
      '# owner is named: a personal space is not listed for anyone else.',
      'read:',
      '  - deny everyone',
      '---',
      '# THIS BLOCK (the body) governs the FOLDER — one person\'s private space.',
      '# `deny everyone` keeps it closed even when the repository root grants',
      '# `read: everyone`; only the owner is named — not even Admin reads it.',
      '# To share it, add a person as `Name <email>` or a role under `read:`.',
      'read:',
      '  - deny everyone',
      '',
    ].join('\n'),
    creator,
  );
  return spliceGrant(seeded, 'read', creatorPrincipal(creator), { allowScalar: false, target: 'node' }).text;
}

/**
 * `base` — an access.md in the two-block shape — with `creator` named under
 * `read`, `write` and `owner` of the folder: how a plugin made by someone is
 * run by them. Exported for the one other door that brings a plugin into
 * being, a starter pack (`modules/onboarding`), whose shipped rules it adds
 * the admin who applied the pack to.
 */
export function withCreatorGrants(base: string, creator: { name: string; email: string }): string {
  const principal = creatorPrincipal(creator);
  let out = base;
  for (const verb of ['read', 'write', 'owner'] as const) {
    out = spliceGrant(out, verb, principal, { allowScalar: false, target: 'folder' }).text;
  }
  return out;
}
