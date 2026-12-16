/**
 * Reads the access rules a space's files used to carry (`access.md` files
 * and the access keys in a file's frontmatter) and writes them as rows. It
 * runs once per space. After it, no code reads a rule from a file.
 */
import { PLUGIN_MANIFEST_FILE, pluginIdentityOf } from '@bevel-software/platform-shared';
import {
  AGENTS_CANONICAL,
  EVERYONE_CANONICAL,
  KNOWN_VERBS,
  canonicalRoleName,
  isAccessMdPath,
  parseAccessFile,
  parseOwnAccessEntries,
  parsePluginPrincipalKey,
  requiredVerbsFor,
  sourceVerbsFor,
  splitPrincipalToken,
  type ParsedEntry,
  type Verb,
} from '../access-model/index.js';
import {
  KIND_NODE_KIND,
  distinctWords,
  type IAccessRules,
  type RuleChangeBy,
  type RulePrincipal,
  type RuleTarget,
  type RuleWord,
  type RuleWriter,
} from '../access-index/index.js';
import { activeGroups, type RolesGroupsSnapshot } from '../roles-groups/index.js';
import type { DbExecutor } from '../database/index.js';
import { comparePathComponents } from '../../shared/path-order.js';

/** One file of a space, by its path inside the space. */
export interface ImportedFile {
  readonly path: string;
  readonly text: string;
}

export interface AccessImport {
  readonly spaceId: string;
  /** The space's files that may carry rules: every `access.md`, every plugin manifest, every text file with frontmatter. */
  readonly files: Iterable<ImportedFile>;
  /**
   * The `access.md` files of the folders above the space's folder in its
   * repository, farthest first. Their rules reached into the space, so they
   * are written on the space's top.
   */
  readonly above?: readonly string[];
  /**
   * Kinds of node that were files at the root of this space's repository
   * (roles and groups), and the `access.md` of that root. Whoever its read
   * rules name starts with read on the node of each kind that has no rules
   * yet.
   */
  readonly kindReaders?: { readonly kinds: readonly string[]; readonly rootRules: string };
}

export interface AccessImportOutcome {
  /** Rules written. */
  readonly rules: number;
  /** What was not written, and why, in sentences for the log. */
  readonly skipped: string[];
  /** The nodes whose rules changed. */
  readonly nodeIds: string[];
}

type Entries = Record<Verb, ParsedEntry[]>;

function emptyEntries(): Entries {
  const out = {} as Entries;
  for (const verb of KNOWN_VERBS) out[verb] = [];
  return out;
}

function sameWho(a: ParsedEntry, b: ParsedEntry): boolean {
  return a.kind === 'user' ? b.kind === 'user' && a.email === b.email : b.kind === 'role' && a.role === b.role;
}

/** The verbs a grant of `verb` confers, and the verbs a denial of `verb` takes away. */
function conferredBy(verb: Verb): Verb[] {
  return KNOWN_VERBS.filter((target) => sourceVerbsFor(target).includes(verb));
}
function strippedBy(verb: Verb): Verb[] {
  return KNOWN_VERBS.filter((target) => requiredVerbsFor(target).includes(verb));
}

/**
 * Put the rules of a folder above (`farther`) under the rules of the scope
 * they reached into (`nearer`), as one scope. One scope cannot say "the
 * nearer rule wins", so where the two disagree the result is the stricter:
 *
 *   - a farther denial stays, unless the nearer rules name the same
 *     principal for that verb (then the nearer rule already decided);
 *   - a farther grant stays only when no nearer denial takes away a verb the
 *     grant confers. Otherwise it is left out and said.
 */
function foldAbove(nearer: Entries, farther: Entries, label: string, skipped: string[]): Entries {
  const out = emptyEntries();
  for (const verb of KNOWN_VERBS) out[verb] = [...nearer[verb]];
  const deniedVerbs = new Set<Verb>();
  for (const verb of KNOWN_VERBS) {
    if (nearer[verb].some((entry) => entry.deny)) for (const stripped of strippedBy(verb)) deniedVerbs.add(stripped);
  }
  for (const verb of KNOWN_VERBS) {
    for (const entry of farther[verb]) {
      // Decided nearer: a rule of this verb for the same principal, or a grant of a verb that confers it.
      const named =
        nearer[verb].some((n) => sameWho(n, entry)) ||
        sourceVerbsFor(verb).some((other) => nearer[other].some((n) => !n.deny && sameWho(n, entry)));
      if (named) continue;
      if (entry.deny) {
        out[verb].push(entry);
        continue;
      }
      if (conferredBy(verb).some((conferred) => deniedVerbs.has(conferred))) {
        const who = entry.kind === 'user' ? entry.email : entry.displayRole;
        skipped.push(`${label}: the grant of ${verb} to ${who} is not kept, because a rule nearer the space denies it to someone`);
        continue;
      }
      out[verb].push(entry);
    }
  }
  return out;
}

/** Who a parsed entry names, among the roles, groups and plugins that exist. Null when it names nothing known. */
export function rulePrincipalOf(entry: ParsedEntry, known: RolesGroupsSnapshot, plugins: ReadonlySet<string>): RulePrincipal | null {
  if (entry.kind === 'user') return { kind: 'person', email: entry.email, displayName: entry.displayName || undefined };
  if (entry.role === EVERYONE_CANONICAL) return { kind: 'everyone' };
  if (entry.role === AGENTS_CANONICAL) return { kind: 'agents' };
  const plugin = parsePluginPrincipalKey(entry.role);
  if (plugin) return plugins.has(plugin.slug) ? { kind: 'plugin', plugin: plugin.slug, verb: plugin.verb } : null;
  const { prefix, name } = splitPrincipalToken(entry.role);
  const role = known.roles.find((r) => canonicalRoleName(r.name) === name);
  const group = activeGroups(known).find((g) => canonicalRoleName(g.name) === name);
  // A bare name is the role when there is one, otherwise the group.
  if (prefix !== 'group' && role) return { kind: 'role', name: role.name };
  if (prefix !== 'role' && group) return { kind: 'group', name: group.name };
  return null;
}

async function writeEntries(
  writer: RuleWriter,
  target: RuleTarget,
  entries: Entries,
  known: RolesGroupsSnapshot,
  plugins: ReadonlySet<string>,
  label: string,
  out: { rules: number; skipped: string[] },
): Promise<void> {
  for (const verb of KNOWN_VERBS) {
    for (const entry of entries[verb]) {
      const principal = rulePrincipalOf(entry, known, plugins);
      if (!principal) {
        out.skipped.push(`${label}: '${entry.kind === 'user' ? entry.email : entry.displayRole}' names no role, group or plugin, so its rule is not kept`);
        continue;
      }
      const word = { verb, deny: entry.deny };
      const done = await writer.edit({
        target,
        principal,
        next: (now) => distinctWords([...now, word]),
        action: 'import',
        verb,
      });
      if (done.ok) out.rules += 1;
      else out.skipped.push(`${label}: not kept (${done.reason === 'no-node' ? 'nothing is at this path' : 'the principal does not exist'})`);
    }
  }
}

/** One rule a file was under. */
export interface FileRule extends RuleWord {
  readonly principal: RulePrincipal;
}

/**
 * The rules one file was under, from its own frontmatter and the `access.md`
 * of every folder above it (`above`, farthest first), as the rules of a
 * single node: for a distribution that takes a file out of git and keeps it
 * as a node of no space. A plugin's group is not kept: it is none before the
 * spaces are made.
 */
export function rulesOfFile(text: string, above: readonly string[], known: RolesGroupsSnapshot): { rules: FileRule[]; skipped: string[] } {
  const skipped: string[] = [];
  let entries = parseOwnAccessEntries(text) ?? emptyEntries();
  for (const folder of [...above].reverse()) {
    const parsed = parseAccessFile(folder, 'access.md');
    if (parsed.ok) entries = foldAbove(entries, parsed.file.entries, 'a folder above', skipped);
    else skipped.push(...parsed.errors);
  }
  const rules = KNOWN_VERBS.flatMap((verb) =>
    entries[verb].flatMap((entry) => {
      const principal = rulePrincipalOf(entry, known, new Set());
      if (principal) return [{ principal, verb, deny: entry.deny }];
      const ofPlugin = entry.kind !== 'user' && parsePluginPrincipalKey(entry.role) !== null;
      skipped.push(`'${entry.kind === 'user' ? entry.email : entry.displayRole}' names ${ofPlugin ? "a plugin's group" : 'no role or group'}, so its rule is not kept`);
      return [];
    }),
  );
  return { rules, skipped };
}

function dirOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut === -1 ? '' : path.slice(0, cut);
}

function manifestOf(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Write the rules the files of one space carry. Everything lands together.
 * Running it twice writes nothing the second time.
 */
export async function importAccessRules(
  rules: IAccessRules,
  known: RolesGroupsSnapshot,
  input: AccessImport,
  by: RuleChangeBy = { userId: null },
  /** Run in the same transaction, once the rules are written: where a space is marked as imported. */
  then?: (tx: DbExecutor | null) => Promise<void>,
): Promise<AccessImportOutcome> {
  const folders = new Map<string, Entries>();
  const own = new Map<string, Entries>();
  const pluginDirs = new Map<string, string>();
  const out = { rules: 0, skipped: [] as string[] };

  for (const file of input.files) {
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    if (name === PLUGIN_MANIFEST_FILE) {
      const dir = dirOf(file.path);
      if (dir !== '') pluginDirs.set(dir, pluginIdentityOf(manifestOf(file.text), dir.slice(dir.lastIndexOf('/') + 1)));
      continue;
    }
    if (isAccessMdPath(file.path)) {
      // Only the rules for the folder. What the file said about itself is not kept: it is no longer a place rules live.
      const parsed = parseAccessFile(file.text, file.path);
      if (parsed.ok) folders.set(parsed.file.dir, parsed.file.entries);
      else out.skipped.push(...parsed.errors.map((error) => `${error}, so the file's rules are not kept`));
      continue;
    }
    const entries = parseOwnAccessEntries(file.text);
    if (entries) own.set(file.path, entries);
  }

  // The folders above the space, nearest first, under the space's own top.
  const above = (input.above ?? []).map((text, i) => ({ text, label: `access.md ${input.above!.length - i} above the space` }));
  let top = folders.get('') ?? emptyEntries();
  for (const { text, label } of above.reverse()) {
    const parsed = parseAccessFile(text, 'access.md');
    if (parsed.ok) top = foldAbove(top, parsed.file.entries, label, out.skipped);
    else out.skipped.push(...parsed.errors.map((error) => `${label}: ${error}, so its rules are not kept`));
  }
  if (KNOWN_VERBS.some((verb) => top[verb].length > 0)) folders.set('', top);

  const written = await rules.write(by, async (writer) => {
    const plugins = new Set<string>();
    // In the order a walk of the tree meets them, so that of two folders that claim one plugin id
    // the one the catalogue shows is the one the rules name.
    for (const [dir, plugin] of [...pluginDirs].sort(([a], [b]) => comparePathComponents(a, b))) {
      if (await writer.setPlugin({ spaceId: input.spaceId, path: dir }, plugin)) plugins.add(plugin);
      else out.skipped.push(`${dir}: another folder is the plugin '${plugin}' already, so this one has no permission groups`);
    }
    // Plugins of other spaces can be named too.
    const held = await rules.snapshot();
    for (const plugin of held.plugins) plugins.add(plugin.plugin);
    for (const [dir, entries] of folders) {
      await writeEntries(writer, { spaceId: input.spaceId, path: dir }, entries, known, plugins, dir === '' ? 'the top of the space' : dir, out);
    }
    for (const [path, entries] of own) await writeEntries(writer, { spaceId: input.spaceId, path }, entries, known, plugins, path, out);
    if (input.kindReaders) {
      const root = parseAccessFile(input.kindReaders.rootRules, 'access.md');
      const read = root.ok ? { ...emptyEntries(), read: root.file.entries.read } : emptyEntries();
      const ruled = new Set(held.rules.filter((rule) => rule.node.kind === KIND_NODE_KIND).map((rule) => rule.node.name));
      for (const kind of input.kindReaders.kinds) {
        if (!ruled.has(kind)) await writeEntries(writer, { kind }, read, known, plugins, `Nodes/${kind}`, out);
      }
    }
    await then?.(writer.tx);
  });
  return { rules: out.rules, skipped: out.skipped, nodeIds: written.nodeIds };
}
