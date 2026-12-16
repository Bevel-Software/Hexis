import {
  PLUGIN_MANIFEST_FILE,
  extractFrontmatter,
  linkedSkillRoots,
} from '@bevel-software/platform-shared';
import type { KbContext } from '../../shared/kb-context.js';

/**
 * The patch bumps a change needs when it lands on the default branch.
 *
 * A skill's declared version moves forward when its content changes, so a
 * load by version stays unique: a change bumps the `metadata.version` of
 * each skill it touches and the `version` of each plugin whose inputs it
 * touches (its own folder plus the skill roots it links). A change that
 * already carries a greater version gets no bump, and neither do a new
 * skill or plugin and a version that is not `major.minor.patch` on either
 * side: there is nothing to compare against.
 */

const SKILL_FILE = 'SKILL.md';

/** `major.minor.patch`, no pre-release or build part. */
const SKILL_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export interface VersionBumpTree {
  /** Repo paths (relative to the KB clone) the change writes, against the tip it lands on. */
  changedPaths: readonly string[];
  /** Repo paths of the plugin manifests in the tree being landed. */
  manifestPaths: readonly string[];
  /** A file's text on the tip the change lands on, null when it is not there. */
  readBase(repoPath: string): Promise<string | null>;
  /** A file's text in the tree being landed, null when it is not there. */
  readNext(repoPath: string): Promise<string | null>;
}

export interface VersionBump {
  /** Repo path of the SKILL.md or plugin.json. */
  path: string;
  content: string;
  from: string;
  to: string;
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! < pb[i]! ? -1 : 1;
  return 0;
}

function nextPatch(version: string): string {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch! + 1}`;
}

/** The bump from `base` when `next` is not already greater, else null. */
function bumpTo(base: string | null, next: string | null): string | null {
  if (!base || !next || !SKILL_SEMVER.test(base) || !SKILL_SEMVER.test(next)) return null;
  return compareSemver(next, base) > 0 ? null : nextPatch(base);
}

function manifestVersion(text: string | null): string | null {
  try {
    const version = (JSON.parse(text ?? '') as { version?: unknown }).version;
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

function isUnder(file: string, dir: string): boolean {
  return file === dir || file.startsWith(`${dir}/`);
}

/** The `version` value of a quoted or bare YAML scalar, else null. */
function unquote(raw: string): string | null {
  const value = raw.replace(/\s+#.*$/, '').trim();
  if (value === '') return null;
  return value.replace(/^"([\s\S]*)"$/, '$1').replace(/^'([\s\S]*)'$/, '$1').trim();
}

/** The `metadata.version` line of a frontmatter block, found by scanning lines. */
interface VersionLine {
  value: string;
  /** Offset of the line within the block. */
  offset: number;
  /** The line without its line ending. */
  text: string;
  /** The line ending, empty on a last line without one. */
  ending: string;
  /** Everything after `version:`, quotes and a trailing comment included. */
  tail: string;
}

/**
 * The first `version:` line that is a DIRECT child of the `metadata:`
 * mapping, read line by line so the SAME scan reads the value and places
 * its replacement. The direct children all sit at the mapping's own indent
 * (the first child line sets it); a `version:` deeper inside, under an
 * author note or any other key, is not the platform's and is left alone,
 * as is a version at the top level.
 */
function findMetadataVersion(block: string): VersionLine | null {
  let inMetadata = false;
  let childIndent: string | null = null;
  let offset = 0;
  for (const raw of block.split(/(?<=\n)/)) {
    const ending = /\r?\n$/.exec(raw)?.[0] ?? '';
    const line = raw.slice(0, raw.length - ending.length);
    if (/^metadata:\s*$/.test(line)) {
      inMetadata = true;
    } else if (inMetadata && line.trim() !== '' && !/^\s/.test(line)) {
      break; // a column-0 key ends the metadata mapping
    } else if (inMetadata && line.trim() !== '') {
      if (childIndent === null && !/^\s*#/.test(line)) childIndent = /^ */.exec(line)![0];
      const head = `${childIndent ?? ''}version:`;
      if (line.startsWith(head)) {
        const tail = line.slice(head.length).replace(/^[ \t]+/, '');
        const value = unquote(tail);
        if (value !== null) return { value, offset, text: line, ending, tail };
      }
    }
    offset += raw.length;
  }
  return null;
}

/**
 * `content` with only the value of `metadata.version` replaced; every other
 * byte stays, line endings included. `null` when there is no such line.
 */
function replaceSkillVersion(content: string, nextVersion: string): string | null {
  const fm = extractFrontmatter(content);
  if (fm === null) return null;
  const line = findMetadataVersion(fm.frontmatter);
  if (line === null) return null;
  const quote = /^(["'])/.exec(line.tail.trim())?.[1] ?? '';
  const comment = /(\s+#.*)$/.exec(line.tail)?.[1] ?? '';
  // Without a comment the tail's trailing whitespace is what is left of it,
  // and stays: only the version value is replaced.
  const trailing = comment !== '' ? comment : line.tail.slice(line.tail.trimEnd().length);
  const value = quote !== '' ? `${quote}${nextVersion}${quote}` : nextVersion;
  // The frontmatter block starts right after the opening fence's line break.
  const blockStart = content.indexOf('\n') + 1;
  const replaced = line.text.slice(0, line.text.length - line.tail.length) + value + trailing;
  return (
    content.slice(0, blockStart + line.offset) +
    replaced + line.ending +
    content.slice(blockStart + line.offset + line.text.length + line.ending.length)
  );
}

function skillVersion(content: string | null): string | null {
  const fm = content === null ? null : extractFrontmatter(content);
  return fm === null ? null : findMetadataVersion(fm.frontmatter)?.value ?? null;
}

export async function planVersionBumps(
  kb: Pick<KbContext, 'layout'>,
  tree: VersionBumpTree,
): Promise<VersionBump[]> {
  const { pluginsDir, skillsDir } = kb.layout;
  const changed = tree.changedPaths;
  const bumps: VersionBump[] = [];

  // A skill is the nearest folder above a changed file that has a SKILL.md.
  const skillDirs = new Set<string>();
  for (const file of changed) {
    if (!isUnder(file, pluginsDir) && !isUnder(file, skillsDir)) continue;
    const parts = file.split('/');
    for (let i = parts.length - 1; i >= 2; i--) {
      const dir = parts.slice(0, i).join('/');
      if (skillDirs.has(dir)) break;
      if ((await tree.readNext(`${dir}/${SKILL_FILE}`)) !== null) {
        skillDirs.add(dir);
        break;
      }
    }
  }
  for (const dir of skillDirs) {
    const path = `${dir}/${SKILL_FILE}`;
    const [base, next] = await Promise.all([tree.readBase(path), tree.readNext(path)]);
    if (base === null || next === null) continue;
    const from = skillVersion(base);
    const to = bumpTo(from, skillVersion(next));
    if (to === null || from === null) continue;
    const content = replaceSkillVersion(next, to);
    if (content === null) continue;
    bumps.push({ path, content, from, to });
  }

  for (const path of tree.manifestPaths) {
    if (!isUnder(path, pluginsDir) || !path.endsWith(`/${PLUGIN_MANIFEST_FILE}`)) continue;
    const dir = path.slice(0, -(PLUGIN_MANIFEST_FILE.length + 1));
    const next = await tree.readNext(path);
    let manifest: unknown = null;
    try {
      manifest = JSON.parse(next ?? '');
    } catch {
      continue;
    }
    const inputs = [dir, ...linkedSkillRoots(manifest)];
    if (!changed.some((file) => inputs.some((input) => isUnder(file, input)))) continue;
    const base = await tree.readBase(path);
    const from = manifestVersion(base);
    const current = manifestVersion(next);
    const to = bumpTo(from, current);
    if (to === null || current === null) continue;
    // Only the value changes: every other byte of the manifest stays.
    const content = next!.replace(new RegExp(`("version"\\s*:\\s*")${current.replace(/\./g, '\\.')}"`), `$1${to}"`);
    if (content !== next) bumps.push({ path, content, from: from!, to });
  }
  return bumps;
}
