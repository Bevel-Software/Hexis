import type { SkillUsage } from '../services/library.api';
import type { LibraryItem } from '../state/library-data';

export type LibrarySort = 'most-used' | 'name';

export function skillUsageCounts(item: LibraryItem, usage: SkillUsage | undefined) {
  return item.kind === 'skill' && !item.pending ? usage?.countsByPath.get(item.path) : undefined;
}

export function skillUses(item: LibraryItem, usage: SkillUsage): number {
  return skillUsageCounts(item, usage)?.uses ?? 0;
}
