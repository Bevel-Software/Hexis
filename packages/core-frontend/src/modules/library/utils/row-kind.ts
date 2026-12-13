import type { FileTreeEntry } from '@bevel-software/platform-shared';

/** What a row of Skills & Tools is: a skill, a tool, a folder or a plain file. */
export type RowKind = 'skill' | 'tool' | 'folder' | 'file';

/**
 * What an entry of a space's tree is, told by the entry itself wherever it
 * lies: a folder that holds a `SKILL.md` is a skill, a `.tool` file or an
 * `mcp.json` is a tool. A space needs no folder named Skills or Tools.
 */
export function kindOfEntry(entry: FileTreeEntry): RowKind {
  if (entry.type === 'directory') {
    return entry.children?.some((child) => child.type === 'file' && child.name === 'SKILL.md') ? 'skill' : 'folder';
  }
  return entry.name.endsWith('.tool') || entry.name === 'mcp.json' ? 'tool' : 'file';
}

/** How many skills and tools something holds: "3 skills · 2 tools". */
export function countsLine(skills: number, tools: number): string {
  return `${skills} skills · ${tools} tools`;
}
