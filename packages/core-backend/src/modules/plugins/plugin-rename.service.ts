import path from 'node:path';
import {
  PERSONAL_DIR,
  PERSONAL_PLUGIN_PREFIX,
  PLUGIN_MANIFEST_FILE,
  isReservedPersonalPluginName,
  isPluginIdentifier,
  pluginDisplayNameOf,
  pluginManifestName,
} from '@bevel-software/platform-shared';
import type { AuthUser } from '@bevel-software/platform-shared';
import { PushNeedsAgentResolutionError } from '../../shared/domain-errors.js';
import { repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';
import { mayChangeRules, type IAccessControl } from '../access/index.js';
import type { IAccessRules } from '../access-index/index.js';
import { spaceHolding, type ReleasedPlaces, type SpaceView } from '../spaces/index.js';
import { discoverInSpaces } from './discovery/space-plugins.js';
import type { WorkspaceService } from '../workspace/index.js';
import type { KbContext } from '../../shared/kb-context.js';
import type { PluginSource } from './discovery/plugin-source.js';

export class PluginRenameError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'PluginRenameError';
  }
}

/** The one commit the rename lands as — a scoped batch, pushed. */
export interface RenameCommitDriver {
  commitChanges(workspaceId: string, user: AuthUser, summary: string, onlyPaths: string[]): Promise<unknown>;
}

export interface RenameResult {
  name: string;
  displayName: string;
}

/**
 * Renaming a plugin — its identifier, its display name, or both.
 *
 * The identifier (the manifest's `name`) IS the plugin: the marketplace
 * publishes it, the URLs key on it, and every grant of `plugin/<name>/<verb>`
 * spells it. Changing it is therefore a rename of a principal. The plugin's
 * three permission groups stand for its folder and take the new name, so
 * every rule that names one keeps naming it and no file but the manifest
 * changes. Membership does not change: the same people hold the same verbs
 * under the new name. When the manifest cannot be written or committed, the
 * groups take the old name back.
 *
 * The display name is free text with no consequences: the manifest changes,
 * nothing else does.
 */
export class PluginRenameService {
  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly commits: RenameCommitDriver,
    private readonly accessControl: Pick<IAccessControl, 'canWrite' | 'canRead' | 'isAdmin' | 'rulesChanged'>,
    private readonly rules: Pick<IAccessRules, 'write'>,
    private readonly spaces: () => readonly SpaceView[],
    /** Which spaces hold plugins. */
    private readonly places: Pick<ReleasedPlaces, 'skillsSpaces'>,
    private readonly source: PluginSource,
    private readonly kb: KbContext,
    private readonly events?: {
      emit(event: { kind: 'fs-tree-changed'; workspaceId: string; branch: string }): void;
    },
    private readonly onChanged?: () => void,
  ) {}

  private get kbDirName(): string {
    return this.kb.kbDirName;
  }

  private noteChanged(wsId: string, branch: string): void {
    noteChangedFor(this.events, this.onChanged, wsId, branch);
  }

  /** The READ phase must have seen everything it needed; a hole refuses the rename before any write. */
  private assertComplete(unreadable: string[]): void {
    if (unreadable.length === 0) return;
    throw new PluginRenameError(
      `Some of the knowledge base could not be read (${unreadable.join(', ')}), so the rename cannot be checked against every plugin and grant. Try again, or ask an admin.`,
      503,
      { kind: 'incomplete-discovery', unreadable },
    );
  }

  async rename(
    user: AuthUser,
    current: string,
    patch: { name?: unknown; displayName?: unknown },
  ): Promise<RenameResult> {
    // The plugins of every space. Listing is all that happens here, so it can
    // run before authorization without telling anyone anything.
    const { found, complete } = await discoverInSpaces({ source: this.source, workspace: this.workspaceService, places: this.places });
    const plugins = found.flatMap((f) => f.discovery.plugins);
    const unreadable = [...new Set(found.flatMap((f) => f.discovery.unreadable)), ...(complete ? [] : ['a space'])];
    // Three phases: READ everything, DECIDE, then WRITE. Nothing about the
    // tree — not even that part of it could not be read — reaches a caller
    // before they are known to manage the plugin they name.
    const plugin = plugins.find((p) => p.name === current.trim() && !p.personal);
    const home = found.find((f) => plugin !== undefined && f.discovery.plugins.includes(plugin));
    const wsId = home?.tree.wsId ?? '';
    const branch = home?.space.branch ?? '';
    // Fail closed, like every plugin surface: unknown and not-yours answer alike.
    const manages =
      plugin !== undefined && home !== undefined && (await mayChangeRules(this.accessControl, wsId, user.email, plugin.folder));
    if (!plugin || !manages) {
      throw new PluginRenameError('Unknown plugin', 404, { kind: 'unknown-plugin' });
    }
    if (!plugin.linksAreManaged) {
      throw new PluginRenameError(
        `${plugin.name} is read from an external plugin format; rename it in that repository.`,
        409,
        { kind: 'read-only' },
      );
    }
    const nextName = patch.name === undefined ? plugin.name : String(patch.name).trim();
    // The rules govern a NEW identifier only. The current one is whatever the
    // manifest says — a hand-written name that predates a rule (a reserved
    // prefix, say) must not block a display-name change, and cannot be
    // "fixed" by a rename that keeps it.
    const identifierChanges = nextName !== plugin.name;
    // A NEW identifier is claimed against EVERY plugin there is and rewritten
    // into every grant there is. A listing with a hole in it — a folder or
    // manifest that exists but could not be read — is neither set: the name
    // could belong to what was not seen, the grant could live there. Fail
    // closed; nothing is written. A display-name change claims nothing and
    // touches one manifest, so it needs no more than its own plugin read.
    if (identifierChanges) this.assertComplete(unreadable);
    // An identifier must be its own slug: the marketplace and the collision
    // checks key on `pluginManifestName(name)`, so a name that does not
    // round-trip (longer than the slug's 64 characters, say) would be one
    // thing here and another everywhere it is published.
    if (identifierChanges && (!isPluginIdentifier(nextName) || pluginManifestName(nextName) !== nextName)) {
      throw new PluginRenameError(
        'A plugin identifier is lowercase kebab-case: letters, digits and single hyphens, like "sales-team".',
        422,
        { kind: 'bad-name' },
      );
    }
    if (identifierChanges && isReservedPersonalPluginName(nextName)) {
      throw new PluginRenameError(
        `The name "${PERSONAL_DIR}" and the "${PERSONAL_PLUGIN_PREFIX}" namespace are reserved for personal folders. Pick another identifier.`,
        422,
        { kind: 'bad-name' },
      );
    }
    // Taken by SLUG, not by spelling: a bundle may declare a name that is not
    // an identifier, and the marketplace folds every name to its slug — a
    // collision there drops one of the two from the catalog.
    if (identifierChanges && plugins.some((p) => p !== plugin && pluginManifestName(p.name) === nextName)) {
      throw new PluginRenameError(`A plugin named "${nextName}" already exists.`, 409, { kind: 'name-taken' });
    }
    // What the MANIFEST says today, not what discovery resolved: a manifest
    // carrying no `displayName` shows its identifier, and carrying THAT over
    // an identifier change would persist the name the plugin just stopped
    // being called. The stored field is the only thing an untouched display
    // name can mean.
    const storedDisplay =
      typeof plugin.manifest?.displayName === 'string' ? plugin.manifest.displayName.trim() : '';
    const nextDisplay =
      patch.displayName === undefined ? storedDisplay : String(patch.displayName).trim();

    // The manifest, with everything else in it kept. `displayName` is ALWAYS
    // written — equal to the identifier, equal to the folder, whatever the
    // person typed — because the manifest is the only source every reader
    // has. The field is never deleted: an edit that blanks it falls back to
    // the identifier, which is what the plugin is then called.
    const manifest: Record<string, unknown> = { ...(plugin.manifest ?? {}), name: nextName };
    manifest.displayName = nextDisplay || nextName;
    const manifestRel = `${this.kbDirName}/${plugin.folder}/${PLUGIN_MANIFEST_FILE}`;
    const writes: { rel: string; text: string; before: string | null }[] = [
      { rel: manifestRel, text: `${JSON.stringify(manifest, null, 2)}\n`, before: plugin.manifestText },
    ];

    if (identifierChanges) {
      // The plugin's three permission groups take the new name. Every rule
      // that names one keeps naming it: a rule points at the principal.
      if (!(await this.renamePrincipals(user, wsId, plugin.folder, nextName))) {
        throw new PluginRenameError(`A plugin named "${nextName}" already exists.`, 409, { kind: 'name-taken' });
      }
    }

    // Writes and commit share ONE failure envelope: whichever of them fails,
    // the working tree goes back to what origin has — a half-written batch
    // is as much a split principal as a refused commit.
    try {
      for (const w of writes) await this.workspaceService.writeFile(wsId, w.rel, w.text);
      const summary = identifierChanges
        ? `Rename plugin ${plugin.name} to ${nextName}`
        : `Rename plugin ${plugin.name}: display name`;
      await this.commits.commitChanges(
        wsId,
        user,
        summary,
        writes.map((w) => w.rel),
      );
    } catch (err) {
      // One failure is NOT a failed commit: the commit landed locally and only
      // the push did not (the typed hand-off the version-control service throws). Restoring
      // the old bytes then would stack an uncommitted inverse of a real
      // commit; the recovery flow owns that state, so it is left alone — and
      // since the tree DID change, every cache keyed on the old identity is
      // dropped before the error goes up, exactly as on success.
      if (err instanceof PushNeedsAgentResolutionError) {
        this.noteChanged(wsId, branch);
      } else {
        for (const w of writes) {
          if (w.before !== null) await this.workspaceService.writeFile(wsId, w.rel, w.before).catch(() => undefined);
        }
        // The manifest keeps the old name, so the permission groups do too.
        if (identifierChanges) await this.renamePrincipals(user, wsId, plugin.folder, plugin.name).catch(() => undefined);
      }
      throw err;
    }
    this.noteChanged(wsId, branch);
    // Exactly what was persisted, read back through the shared rule — the
    // response and the file can never say two different things.
    return {
      name: nextName,
      displayName: pluginDisplayNameOf(manifest),
    };
  }

  /** Give the permission groups of the plugin at `folder` the name `plugin`. False when another folder is that plugin. */
  private async renamePrincipals(user: AuthUser, wsId: string, folder: string, plugin: string): Promise<boolean> {
    const space = spaceHolding(this.spaces(), repositoryKeyOfWorkspaceId(wsId), folder);
    if (!space) return true;
    const at = { spaceId: space.id, path: space.folder === '' ? folder : folder.slice(space.folder.length + 1) };
    const { value, nodeIds } = await this.rules.write({ userId: user.id }, (writer) => writer.setPlugin(at, plugin));
    this.accessControl.rulesChanged(nodeIds);
    return value;
  }
}

/**
 * The tree changed: drop the plugin caches and tell every session (the
 * access model heard the commit's paths from the git layer). The ONE place this happens, for the landed commit and
 * for the committed-but-unpushed one alike.
 */
function noteChangedFor(
  events: PluginRenameService['events'],
  onChanged: (() => void) | undefined,
  wsId: string,
  branch: string,
): void {
  events?.emit({ kind: 'fs-tree-changed', workspaceId: wsId, branch });
  onChanged?.();
}
