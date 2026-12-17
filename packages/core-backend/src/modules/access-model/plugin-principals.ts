import { comparePathComponents } from '../../shared/path-order.js';
import {
  AGENTS_CANONICAL,
  EVERYONE_CANONICAL,
  PLUGIN_TOKEN_PREFIX,
  PLUGIN_TOKEN_VERBS,
  pluginPrincipalKey,
  sourceVerbsFor,
  type ParsedEntry,
  type PluginTokenVerb,
  type RolesIndex,
  type Verb,
} from './access-grammar.js';

/**
 * Plugin principals, `plugin/<Name>/<verb>`, put into the principal index
 * from the rules that stand on each plugin's folder, so a grant naming one
 * resolves exactly like a group grant: the resolver sees a named principal
 * with member emails and needs no plugin awareness at all.
 *
 * WHAT A PLUGIN'S ROSTER IS: the rules on the plugin's own folder, the ones
 * provisioning writes and joining edits. Three principals per plugin, folded
 * by the resolver's own
 * `sourceVerbsFor` table — the ONE place the nesting is written down, so a
 * roster can never drift from what resolution itself grants (`write` and
 * `download` each imply `read`; `owner` implies all three):
 *
 *   plugin/<slug>/read    everyone under read, write, download or owner
 *   plugin/<slug>/write   everyone under write or owner
 *   plugin/<slug>/owner   everyone under owner
 *
 * The `<slug>` is the plugin's id.
 *
 * Deliberately NOT membership:
 *   - rules that come from above the plugin folder (the top's
 *     `write: Admin`): admins reach the skill through those same rules
 *     anyway, and the roster should be what the plugin's page shows;
 *   - `deny` entries — a denial subtracts nothing here; a plugin that wants
 *     someone out removes the grant;
 *   - other plugin tokens inside a plugin's rules — skipped, so synthesis is
 *     one pass with no recursion and no cycle to detect.
 *
 * `everyone` in a plugin's own rules makes the corresponding principal
 * PUBLIC: no email list can enumerate it, so its key is recorded in
 * `index.publicKeys` and the resolver unions those into every caller's set.
 *
 * Runs AFTER groups are merged (so role and group entries expand through the
 * finished index) and BEFORE unknown-role validation (so plugin tokens in
 * access files count as known).
 */
export function synthesizePluginPrincipals(
  index: RolesIndex,
  /**
   * The folders that are plugins, each with its id, the space it is in and
   * the rules that stand on the folder itself (absent when it has none).
   */
  plugins: ReadonlyArray<{
    readonly slug: string;
    readonly dir: string;
    readonly spaceId: string;
    readonly entries: Record<Verb, ParsedEntry[]> | undefined;
  }>,
): void {
  const claimed = new Set<string>();
  // One order whatever order the plugins came in, so the same plugin wins a
  // name twice claimed. See `comparePathComponents`.
  const ordered = [...plugins].sort((a, b) => comparePathComponents(a.dir, b.dir) || a.spaceId.localeCompare(b.spaceId));
  for (const { slug, dir, spaceId, entries } of ordered) {
    // The claim is made before looking for a roster, or a first plugin
    // without rules would leave its name to a later twin's roster.
    if (claimed.has(slug)) continue;
    claimed.add(slug);
    if (!entries) continue; // a plugin without rules has no roster
    const file = { entries };
    for (const verb of PLUGIN_TOKEN_VERBS) {
      const { emails, everyone, sourceKeys, namedEmails } = holdersOf(index, file, verb);
      const key = pluginPrincipalKey(slug, verb);
      index.byCanonical.set(key, {
        displayName: key,
        emails,
        kind: 'plugin',
        pluginName: slug,
        pluginDir: dir,
        pluginSpaceId: spaceId,
        sourceKeys,
        namedEmails,
      });
      for (const email of emails) {
        let set = index.byEmail.get(email);
        if (!set) {
          set = new Set();
          index.byEmail.set(email, set);
        }
        set.add(key);
      }
      if (everyone) {
        index.publicKeys ??= new Set();
        index.publicKeys.add(key);
      }
    }
  }
}

function holdersOf(
  index: RolesIndex,
  file: { readonly entries: Record<Verb, ParsedEntry[]> },
  verb: PluginTokenVerb,
): { emails: Set<string>; everyone: boolean; sourceKeys: Set<string>; namedEmails: Set<string> } {
  const emails = new Set<string>();
  const sourceKeys = new Set<string>();
  const namedEmails = new Set<string>();
  let everyone = false;
  for (const source of sourceVerbsFor(verb)) {
    for (const entry of file.entries[source]) {
      if (entry.deny) continue;
      if (entry.kind === 'user') {
        emails.add(entry.email);
        namedEmails.add(entry.email);
        continue;
      }
      if (entry.role === EVERYONE_CANONICAL) {
        everyone = true;
        continue;
      }
      if (entry.role === AGENTS_CANONICAL) {
        // The built-in every bot holds has no record and no member list: it
        // is kept as a source, so whoever holds it holds the principal.
        sourceKeys.add(AGENTS_CANONICAL);
        continue;
      }
      if (entry.role.startsWith(PLUGIN_TOKEN_PREFIX)) continue; // no recursion
      const record = index.byCanonical.get(entry.role);
      if (!record) continue; // an unknown role contributes nothing (loadModel warns separately)
      sourceKeys.add(entry.role);
      for (const email of record.emails) emails.add(email);
    }
  }
  return { emails, everyone, sourceKeys, namedEmails };
}
