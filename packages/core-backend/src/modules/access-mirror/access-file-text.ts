/**
 * The text of a generated `access.md`: the rules of one folder, and of the
 * files directly in it that have rules of their own, as the database holds
 * them. The same rules always give the same bytes.
 *
 * The file is for reading and for carrying the folder's identity (`folder:`).
 * Nothing reads rules back from it.
 */
import { ruleHolderText, type AccessVerb, type StoredRule } from '../access-index/index.js';

/** The verbs in the order the file states them. */
const VERB_ORDER: readonly AccessVerb[] = ['read', 'write', 'download', 'owner'];

/** The line that says who writes the file. A YAML comment, so the frontmatter stays one key. */
const GENERATED_COMMENT = '# Written by Hexis from the access settings. Changes made here are not read.';

/** One block of rules: the entries of each verb, as the file spells them. */
export type RuleBlock = ReadonlyMap<AccessVerb, readonly string[]>;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The block of the rules that stand on one node. Per verb: grants first, then denials, each by name. */
export function ruleBlockOf(rules: readonly Pick<StoredRule, 'verb' | 'deny' | 'principal'>[]): RuleBlock {
  const block = new Map<AccessVerb, string[]>();
  for (const verb of VERB_ORDER) {
    const grants = new Set<string>();
    const denials = new Set<string>();
    for (const rule of rules) {
      if (rule.verb !== verb) continue;
      const who = ruleHolderText(rule.principal);
      if (who === null) continue;
      (rule.deny ? denials : grants).add(who);
    }
    if (grants.size + denials.size === 0) continue;
    block.set(verb, [...[...grants].sort(byText), ...[...denials].sort(byText).map((who) => `deny ${who}`)]);
  }
  return block;
}

/** A file name as a YAML key: plain when it reads as one, quoted otherwise. */
function keyOf(name: string): string {
  return /^[A-Za-z0-9_](?:[A-Za-z0-9_. -]*[A-Za-z0-9_.])?$/.test(name) ? name : JSON.stringify(name);
}

function blockLines(block: RuleBlock, indent: string): string[] {
  const lines: string[] = [];
  for (const verb of VERB_ORDER) {
    const entries = block.get(verb);
    if (!entries) continue;
    lines.push(`${indent}${verb}:`);
    for (const entry of entries) lines.push(`${indent}  - ${entry}`);
  }
  return lines;
}

/**
 * The text of the `access.md` of one folder.
 *
 * @param folderId The id of the folder's node (of the space's own node, for the top of a space).
 * @param own The rules on the folder itself.
 * @param files The rules of the files directly in the folder, by file name.
 */
export function accessFileText(folderId: string, own: RuleBlock, files: ReadonlyMap<string, RuleBlock>): string {
  const lines = ['---', `folder: ${folderId}`, GENERATED_COMMENT, '---', ...blockLines(own, '')];
  const named = [...files].filter(([, block]) => block.size > 0).sort(([a], [b]) => byText(a, b));
  if (named.length > 0) {
    lines.push('files:');
    for (const [name, block] of named) lines.push(`  ${keyOf(name)}:`, ...blockLines(block, '    '));
  }
  return `${lines.join('\n')}\n`;
}
