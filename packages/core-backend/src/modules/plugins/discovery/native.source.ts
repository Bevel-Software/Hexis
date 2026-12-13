import path from 'node:path';
import {
  PLUGIN_MANIFEST_FILE,
  PLUGIN_MCP_FILE,
  isPersonalPluginDir,
  isPluginIdentifier,
  linkedSkillRoots,
  pluginDisplayNameOf,
  pluginIdentityOf,
  type KbLayout,
} from '@bevel-software/platform-shared';
import { isAbsence, type IFsProbe } from '../../../shared/fs.contract.js';
import type { DiscoveredPlugin } from './plugin-source.js';

/**
 * A plugin in the layout this platform writes (see `kb-layout.ts`): a folder
 * carrying `plugin.json`, optionally `mcp.json`, and the `access.md` that
 * makes it exist to the index. Called by the walker for every folder it
 * decides is a native plugin; reads the files, decides nothing else.
 *
 * Null when the manifest exists but could not be READ: the manifest is the
 * identity, and a plugin whose identity nobody could see is not listed under
 * a guessed one — it is a hole (`unreadable`), like a folder that could not
 * be listed. The optional `mcp.json` carries no identity, so its read
 * failure is a warning and nothing more.
 */
export async function readNativePlugin(
  disk: IFsProbe,
  dir: string,
  folder: string,
  relFolder: string,
  warnings: string[],
  unreadable: string[],
  /** Names the plugins root a personal folder sits directly under. */
  layout: KbLayout,
  /** The plugin is in a space kept outside the first repository, where no folder is a personal one. */
  inAnotherRepository = false,
): Promise<DiscoveredPlugin | null> {
  const folderName = path.posix.basename(relFolder);
  // Through the reader the walk used: a tree with no working copy has no files on the disk.
  const readText = (abs: string, inFolder: string, into: string[]) => readTextWith(disk, abs, inFolder, into);
  const manifestRead = await readText(path.join(dir, PLUGIN_MANIFEST_FILE), folder, warnings);
  if (manifestRead.failed) {
    unreadable.push(`${folder}/${PLUGIN_MANIFEST_FILE}`);
    return null;
  }
  // The walker probed the manifest a moment ago; gone now means it vanished
  // between probe and read — then this is no plugin, not one under a guessed name.
  if (manifestRead.text === null) return null;
  const manifestText = manifestRead.text;
  const mcpJsonText = (await readText(path.join(dir, PLUGIN_MCP_FILE), folder, warnings)).text;
  const manifest = parseObject(manifestText);
  if (manifest === null) {
    warnings.push(`${folder}/${PLUGIN_MANIFEST_FILE} is not a JSON object — treated as absent`);
  }
  // The manifest's `name` IS the identity — the grants, the URLs, the
  // marketplace all spell it — when it is an identifier. One that is not
  // (spaces, capitals) is never silently reinterpreted: the folder stands
  // in, and the mismatch is said out loud so a grant written against the
  // manifest's spelling is not a mystery.
  const name = pluginIdentityOf(manifest, folderName);
  // The display name comes from the MANIFEST alone — `displayName`, else
  // `name` — never from the folder. `|| name` is not a folder fallback in
  // disguise: it catches only the manifest that names nothing usable, the
  // same shape `pluginIdentityOf` just stood the folder in for, so the
  // display name follows the identity the reader resolved rather than
  // arriving empty.
  const displayName = pluginDisplayNameOf(manifest) || name;
  // Any PRESENT name that is not an identifier is worth a word — a number or
  // an object as much as a capitalised string. Only an absent name is silent.
  if (manifest && manifest.name !== undefined && !isPluginIdentifier(manifest.name)) {
    // A diagnostic must never be the thing that fails: a non-string name is
    // described by its type, not serialised (a value nested deep enough
    // would blow the stack on the way to a warning).
    const spelled =
      typeof manifest.name === 'string'
        ? `"${manifest.name}"`
        : `a value of type ${Array.isArray(manifest.name) ? 'array' : typeof manifest.name}`;
    warnings.push(
      `${folder}/${PLUGIN_MANIFEST_FILE} names ${spelled}, which is not a plugin identifier (lowercase kebab-case) — the folder stands in as "${name}"`,
    );
  }
  const mcp = parseObject(mcpJsonText);
  // An empty map is no servers, as the bundle reader has it: null, so
  // `mcpServersPath` below names a source only when there is something in it.
  const servers =
    mcp && typeof mcp.mcpServers === 'object' && mcp.mcpServers !== null && !Array.isArray(mcp.mcpServers)
      ? (mcp.mcpServers as Record<string, unknown>)
      : null;
  const mcpServers = servers && Object.keys(servers).length > 0 ? servers : null;
  // The plugin EXISTS to the index when its folder carries an `access.md`
  // (links followed). Absence is "no rules yet"; a probe that fails for any
  // other reason is a hole like an unreadable manifest — the plugin is not
  // listed under a guessed answer, and a writer can refuse.
  let exists: boolean;
  try {
    exists = (await disk.statOrNull(path.join(dir, 'access.md')))?.isFile() ?? false;
  } catch (err) {
    warnings.push(`${folder}/access.md could not be read — ${err instanceof Error ? err.message : String(err)}`);
    unreadable.push(`${folder}/access.md`);
    return null;
  }
  return {
    name,
    displayName,
    folder,
    relFolder,
    // The one structural rule: a direct child of the root with the prefix.
    personal: !inAnotherRepository && isPersonalPluginDir(folder, layout),
    exists,
    manifest,
    manifestText,
    linkedRoots: linkedSkillRoots(manifest),
    mcpServers,
    mcpJsonText,
    manifestPath: `${folder}/${PLUGIN_MANIFEST_FILE}`,
    mcpServersPath: mcpServers ? `${folder}/${PLUGIN_MCP_FILE}` : null,
    linksAreManaged: true,
  };
}

/**
 * A file's text — null when there is no such file — and whether a file that
 * IS there could not be read. Absence and failure are different answers;
 * the caller decides what a failure means for the file in question.
 */
async function readTextWith(
  disk: Pick<IFsProbe, 'readTextFile'>,
  abs: string,
  folder: string,
  warnings: string[],
): Promise<{ text: string | null; failed: boolean }> {
  try {
    return { text: await disk.readTextFile(abs), failed: false };
  } catch (err) {
    if (isAbsence(err)) return { text: null, failed: false };
    warnings.push(`${folder}/${path.basename(abs)} could not be read — ${err instanceof Error ? err.message : String(err)}`);
    return { text: null, failed: true };
  }
}

function parseObject(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
