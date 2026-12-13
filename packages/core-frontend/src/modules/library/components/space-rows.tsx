import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { File, Folder, Star, Wrench } from 'lucide-react';
import { Badge } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import type { ReachableSpace } from '../../spaces';
import { SpaceSourcePill } from '../../spaces/components/space-parts';
import type { LibraryItem } from '../state/library-data';
import { pathForSpace } from '../routes/library-paths';
import { countsLine, type RowKind } from '../utils/row-kind';
import { StatusDot } from './StatusDot';

const ICONS: Record<RowKind, typeof Star> = { skill: Star, tool: Wrench, folder: Folder, file: File };

/** The small icon that says what a row is. */
export function KindIcon({ kind, size = 14 }: { kind: RowKind; size?: number }) {
  const Icon = ICONS[kind];
  return <Icon size={size} aria-hidden="true" className="flex-none text-ink-faint" />;
}

const SECTION_LABEL = 'text-label uppercase text-ink-faint';

/** The heading of a list on a Skills & Tools page: its name and how many it lists. */
export function ListHeading({ children, count, className }: { children: ReactNode; count: number; className?: string }) {
  return (
    <div className={cn('mb-2 flex items-center gap-2', className)}>
      <span className={SECTION_LABEL}>{children}</span>
      <span className="text-meta text-ink-faint">{count}</span>
    </div>
  );
}

/** One space on Everything and Owned by me: its name, what it is for, where it is kept and what it holds. */
export function SpaceCard({ space, skills, tools }: { space: ReachableSpace; skills: number; tools: number }) {
  return (
    <Link
      to={pathForSpace(space.id)}
      className="mb-2 flex items-center gap-3 rounded-lg border border-line bg-surface px-[18px] py-3.5 shadow-card transition-colors hover:border-line-strong hover:bg-surface-hover"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-strong font-semibold text-ink">{space.name}</span>
        {space.description && <span className="block truncate text-detail text-ink-muted">{space.description}</span>}
      </span>
      {space.owned && (
        <Badge tone="outline" size="xs" className="flex-none uppercase">
          Owner
        </Badge>
      )}
      <SpaceSourcePill space={space} mirrorsOnly />
      <span className="flex-none whitespace-nowrap text-meta text-ink-faint">{countsLine(skills, tools)}</span>
    </Link>
  );
}

/**
 * One skill or tool in a flat list: its icon, its name, and at the right
 * what it is and the space it is in. A proposal and an item that needs a
 * person say so beside the name.
 */
export function ItemRow({
  item,
  spaceName,
  onOpen,
}: {
  item: LibraryItem;
  /** The space the item lies in, or null when it lies in none. */
  spaceName: string | null;
  onOpen(item: LibraryItem): void;
}) {
  const kind = item.kind === 'integration' ? 'Tool' : 'Skill';
  return (
    <button
      type="button"
      data-testid={`library-row-${item.kind}-${item.id}`}
      onClick={() => onOpen(item)}
      className={cn(
        'mb-1 flex w-full items-center gap-3 rounded-lg border border-line bg-surface px-3.5 py-2 text-left transition-colors',
        'hover:border-line-strong hover:bg-surface-hover',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-muted',
        item.pending && 'border-dashed',
      )}
    >
      <KindIcon kind={item.kind === 'integration' ? 'tool' : 'skill'} />
      <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink" title={item.description || undefined}>
        {item.name}
      </span>
      {item.pending ? (
        <Badge tone="wait" size="xs" className="flex-none uppercase">
          In review
        </Badge>
      ) : (
        item.status.state !== 'ok' && (
          <span className="flex flex-none items-center gap-1.5 text-meta font-semibold text-ink-muted" title={item.status.hint}>
            <StatusDot state={item.status.state} />
            {item.status.text}
          </span>
        )
      )}
      <span className="flex-none whitespace-nowrap text-meta text-ink-faint">
        {spaceName ? `${kind} · ${spaceName}` : kind}
      </span>
    </button>
  );
}
