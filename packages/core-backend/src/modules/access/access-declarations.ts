import { EVERYONE_CANONICAL, KNOWN_VERBS, type ParsedEntry, type Verb } from '../access-model/index.js';
import type { AccessModel } from './access-resolver.js';

/**
 * The rules that stand inside a folder: on the folders and files below it.
 * They override the folder's own rules for the principals they name. This
 * only reports the rules as they are stored; it judges nothing.
 */

/** A principal a rule names, in wire form. */
export type DeclarationPrincipal =
  | { kind: 'role'; role: string }
  | { kind: 'user'; email: string; name: string }
  | { kind: 'everyone' };

/** One rule: a verb, granted or denied, and who it names. */
export interface DeclarationEntry {
  verb: Verb;
  deny: boolean;
  principal: DeclarationPrincipal;
}

export interface AccessDeclaration {
  /** The folder or file the rules stand on, as a path of the tree. */
  governs: string;
  source: 'folder' | 'file';
  entries: DeclarationEntry[];
}

function toEntries(entries: Record<Verb, ParsedEntry[]>): DeclarationEntry[] {
  const out: DeclarationEntry[] = [];
  for (const verb of KNOWN_VERBS) {
    for (const entry of entries[verb]) {
      const principal: DeclarationPrincipal =
        entry.kind === 'user'
          ? { kind: 'user', email: entry.email, name: entry.displayName }
          : entry.role === EVERYONE_CANONICAL
            ? { kind: 'everyone' }
            : { kind: 'role', role: entry.displayRole };
      out.push({ verb, deny: entry.deny, principal });
    }
  }
  return out;
}

/** Every folder and file below `folder` (not `folder` itself) that has rules, by path. */
export function declarationsUnder(model: AccessModel, folder: string): AccessDeclaration[] {
  const below = (path: string): boolean => (folder === '' ? path !== '' : path.startsWith(`${folder}/`));
  const out: AccessDeclaration[] = [];
  for (const [dir, rules] of model.accessFilesByDir) {
    if (!below(dir)) continue;
    const entries = toEntries(rules.entries);
    if (entries.length > 0) out.push({ governs: dir, source: 'folder', entries });
  }
  for (const [path, own] of model.ownByPath) {
    if (!below(path)) continue;
    const entries = toEntries(own);
    if (entries.length > 0) out.push({ governs: path, source: 'file', entries });
  }
  return out.sort((a, b) => (a.governs < b.governs ? -1 : a.governs > b.governs ? 1 : 0));
}
