import path from 'node:path';
import {
  PERSONAL_DIR,
  PERSONAL_PLUGIN_PREFIX,
  PLUGIN_MANIFEST_FILE,
  personalFolderLeaf,
  personalLeafHoldsId,
} from '@bevel-software/platform-shared';
import type { KbContext } from '../../../../shared/kb-context.js';
import { isAbsence, isSkippedEntry, type IFsProbe } from '../../../../shared/fs.contract.js';
import type { KbBranch, OnServerStart, ServerStartContext, StepResult } from '../on-server-start.js';

/**
 * The owner of a legacy personal plugin, by the id its folder carries: their
 * email, or null when no account has that id any more. A lookup that FAILS
 * throws; the step then leaves that folder where it is and says why.
 */
export type PersonalOwnerLookup = (userId: string) => Promise<string | null>;

/**
 * Move every personal plugin from the layout it had, `<plugins root>/personal-<id>/`,
 * to the one every personal folder shares, `<plugins root>/personal/<email part>-<id>/`
 * (`<plugins root>/personal/<id>/` when the owner's account is gone). On
 * every branch, drafts included, so a draft made before the upgrade carries
 * the folder at the new path with its changes in it; the runner lands one
 * commit per branch.
 *
 * A MOVE and nothing else: the manifest keeps the identifier and display
 * name it had, the access file keeps its rules, so the plugin is the same
 * plugin, as private as it was. Idempotent: a branch with no legacy folder
 * left is not touched.
 *
 * A folder that cannot move stays where it is, and keeps working there (the
 * provisioning service looks at the old path second): the plugins root
 * already holds `personal` as a plugin or as a folder of other content, the
 * target is taken, or the owner could not be looked up. The step answers
 * `partial` naming every such folder and the reason, and the start goes on.
 */
export class PersonalPluginsLayoutStep implements OnServerStart {
  readonly name = 'personal-plugins-layout';

  constructor(
    private readonly disk: IFsProbe,
    /** Read per run, never captured: the setup-completing save may rename the plugins root first. */
    private readonly kb: Pick<KbContext, 'layout'>,
    private readonly ownerEmail: PersonalOwnerLookup,
  ) {}

  async run(ctx: ServerStartContext): Promise<StepResult> {
    // One lookup per id for the whole run: a person's folder sits on many branches.
    const owners = new Map<string, Promise<string | null>>();
    const lookup = (id: string) => {
      let found = owners.get(id);
      if (!found) owners.set(id, (found = this.ownerEmail(id)));
      return found;
    };
    const stayed: string[] = [];
    for (const branch of await ctx.allBranches()) {
      stayed.push(...(await this.moveOn(branch, lookup)));
    }
    if (stayed.length === 0) return { outcome: 'ok' };
    return {
      outcome: 'partial',
      reason: `personal plugins left at their old path, where they keep working: ${stayed.join('; ')}`,
    };
  }

  /** Declare the moves on one branch; answers the folders that stayed, each with its reason. */
  private async moveOn(branch: KbBranch, ownerEmail: PersonalOwnerLookup): Promise<string[]> {
    const pluginsDir = this.kb.layout.pluginsDir;
    const repoDir = await branch.repoDir();
    const entries = await this.disk.listDir(path.join(repoDir, pluginsDir));
    if (entries === null) return [];
    const legacy = entries.filter((e) => e.isDirectory() && e.name.startsWith(PERSONAL_PLUGIN_PREFIX)).map((e) => e.name);
    if (legacy.length === 0) return [];
    const at = (folder: string) => `${branch.name}: ${pluginsDir}/${folder}`;
    const blocked = await this.parentRefusal(repoDir, entries);
    if (blocked) return legacy.map((folder) => `${at(folder)} (${blocked})`);

    const leaves = new Set(
      ((await this.disk.listDir(path.join(repoDir, pluginsDir, PERSONAL_DIR))) ?? []).filter((e) => e.isDirectory()).map((e) => e.name),
    );
    const stayed: string[] = [];
    const moved: string[] = [];
    for (const folder of legacy) {
      const id = folder.slice(PERSONAL_PLUGIN_PREFIX.length);
      // A folder for this person already at the new path (made by the app on
      // a branch the move had not reached, say): two folders for one person
      // would be one too many, and merging them is a person's call.
      const twin = [...leaves].find((leaf) => personalLeafHoldsId(leaf, id));
      if (twin !== undefined) {
        stayed.push(`${at(folder)} (${pluginsDir}/${PERSONAL_DIR}/${twin} is already there for the same person)`);
        continue;
      }
      // The name alone does not make it one: a folder somebody called
      // `personal-…` by hand is theirs and stays. A personal plugin's
      // manifest carries its folder's name as its identifier.
      const notOne = await this.notPersonalPlugin(repoDir, folder);
      if (notOne) {
        stayed.push(`${at(folder)} (${notOne})`);
        continue;
      }
      let email: string | null;
      try {
        email = await ownerEmail(id);
      } catch (err) {
        stayed.push(`${at(folder)} (its owner could not be looked up: ${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      const leaf = email === null ? id : personalFolderLeaf({ id, email });
      branch.move(`${pluginsDir}/${folder}`, `${pluginsDir}/${PERSONAL_DIR}/${leaf}`);
      leaves.add(leaf);
      moved.push(`${pluginsDir}/${folder} → ${pluginsDir}/${PERSONAL_DIR}/${leaf}`);
    }
    if (moved.length > 0) {
      branch.note(`Move ${moved.length === 1 ? 'a personal plugin' : `${moved.length} personal plugins`} to ${pluginsDir}/${PERSONAL_DIR}/`);
      for (const line of moved) branch.note(line);
    }
    return stayed;
  }

  /**
   * Why the legacy `folder` is not known to be a personal plugin, or null
   * when it is one: its manifest's identifier is the folder's own name. No
   * manifest, or one that does not parse, is not one; a manifest that could
   * not be read is said as that, not as a folder that is not a plugin.
   */
  private async notPersonalPlugin(repoDir: string, folder: string): Promise<string | null> {
    const notOne = `its plugin.json does not name it ${folder}, so it is not a personal plugin`;
    let text: string;
    try {
      text = await this.disk.readTextFile(path.join(repoDir, this.kb.layout.pluginsDir, folder, PLUGIN_MANIFEST_FILE));
    } catch (err) {
      if (isAbsence(err)) return notOne;
      return `its plugin.json could not be read: ${err instanceof Error ? err.message : String(err)}`;
    }
    try {
      return (JSON.parse(text) as { name?: unknown } | null)?.name === folder ? null : notOne;
    } catch {
      return notOne;
    }
  }

  /**
   * Why nothing may move into `<plugins root>/personal` on this branch, or
   * null when it may. It is ours to fill only when it is absent or holds
   * nothing but folders (personal plugins moved there before): a file
   * directly in it (a manifest, an access file, a readme) makes it somebody's
   * plugin or folder, whose discovery would claim every personal plugin.
   */
  private async parentRefusal(repoDir: string, rootEntries: Array<{ name: string; isDirectory(): boolean }>): Promise<string | null> {
    const pluginsDir = this.kb.layout.pluginsDir;
    const parent = rootEntries.find((e) => e.name.toLowerCase() === PERSONAL_DIR);
    if (!parent) return null;
    if (parent.name !== PERSONAL_DIR || !parent.isDirectory()) {
      return `${pluginsDir}/${parent.name} is already there and is not the folder personal plugins go in`;
    }
    const file = claimedBy((await this.disk.listDir(path.join(repoDir, pluginsDir, PERSONAL_DIR))) ?? []);
    return file ? `${pluginsDir}/${PERSONAL_DIR} is already a plugin or a folder of other content (it holds ${file})` : null;
  }
}

/**
 * The file that makes `<plugins root>/personal` somebody's plugin or folder
 * rather than the folder personal plugins sit in, given its entries: any
 * file directly in it (a manifest, an access file, a readme) — or null when
 * it holds nothing but folders. One test for both start-up steps: the move
 * does not move into such a folder, and the step that keeps personal spaces
 * closed does not read its subfolders as anybody's.
 */
export function claimedBy(inside: ReadonlyArray<{ name: string; isDirectory(): boolean }>): string | null {
  return inside.find((e) => !e.isDirectory() && !isSkippedEntry(e.name))?.name ?? null;
}
