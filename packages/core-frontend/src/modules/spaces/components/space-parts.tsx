import type { HTMLAttributes, ReactNode } from 'react';
import { AlertTriangle, GitBranch } from 'lucide-react';
import { Badge } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import type { SpaceSummary } from '../services/spaces.api';
import { MIRROR_PILL, repositoryLabel } from '../utils/mirror-sync';

/**
 * Where a space's content is kept, as a pill: "Managed" for one Hexis keeps,
 * the direction for a mirror, and "Sync failed" for a mirror whose last sync
 * failed. `mirrorsOnly` leaves "Managed" out, where only a mirror is news.
 */
export function SpaceSourcePill({
  space,
  mirrorsOnly = false,
}: {
  space: Pick<SpaceSummary, 'mirror'>;
  mirrorsOnly?: boolean;
}) {
  const mirror = space.mirror;
  if (!mirror) {
    if (mirrorsOnly) return null;
    return (
      <Badge tone="outline" size="xs" className="flex-none uppercase">
        Managed
      </Badge>
    );
  }
  if (mirror.lastSyncError) {
    return (
      <Badge tone="danger" size="xs" className="flex-none gap-1 uppercase" title={mirror.lastSyncError}>
        <AlertTriangle size={10} aria-hidden="true" />
        Sync failed
      </Badge>
    );
  }
  const pill = MIRROR_PILL[mirror.syncDirection];
  return (
    <Badge
      tone="outline"
      size="xs"
      className="flex-none gap-1 border-transparent bg-accent/10 font-semibold uppercase text-accent"
      title={`${pill.title}: ${repositoryLabel(mirror.url)}`}
    >
      <GitBranch size={10} aria-hidden="true" />
      {pill.label}
    </Badge>
  );
}

/**
 * One of the two cards that say where a space's content is kept. With
 * `selected` given it is a radio of a group. Without, it is a button that
 * goes on to the next step.
 */
export function ChoiceCard({
  icon,
  title,
  text,
  selected,
  disabled = false,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  selected?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  const radio = selected !== undefined;
  return (
    <button
      type="button"
      role={radio ? 'radio' : undefined}
      aria-checked={radio ? selected : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex items-start gap-2.5 rounded-lg border bg-surface p-3 text-left transition-colors hover:bg-surface-hover',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-muted disabled:cursor-not-allowed',
        selected ? 'border-accent ring-1 ring-accent' : 'border-line-strong',
      )}
    >
      <span className={cn('mt-0.5 flex-none', selected ? 'text-accent' : 'text-ink-muted')}>{icon}</span>
      <span className="min-w-0">
        <span className="block text-ui font-semibold text-ink">{title}</span>
        <span className="block text-detail text-ink-muted">{text}</span>
      </span>
    </button>
  );
}

/** A sunken line of a space form: a state at the left, an action at the right. */
export function SpaceLine({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-2.5 rounded-md border border-line bg-sunken px-3 py-2 text-detail text-ink-muted',
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}
