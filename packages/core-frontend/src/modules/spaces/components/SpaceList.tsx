import type { ReactNode } from 'react';
import { AlertTriangle, ChevronRight, GitBranch, Plus, Settings } from 'lucide-react';
import { IconButton } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import type { SpaceSummary } from '../services/spaces.api';
import type { ReachableSpace } from '../utils/space-location';

/** A space's mark: its first letter on a tile. */
export function SpaceMark({ name, size = 'sm' }: { name: string; size?: 'sm' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex flex-none items-center justify-center border border-line-strong bg-surface font-bold text-ink-muted',
        size === 'lg' ? 'h-12 w-12 rounded-lg text-xl' : 'h-4.5 w-4.5 rounded-xs text-micro',
      )}
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

/** For a mirror: a small sign that the space is synced with a repository, red when the last sync failed. */
export function SpaceSyncMark({ space }: { space: Pick<SpaceSummary, 'mirror'> }) {
  if (!space.mirror) return null;
  const failed = space.mirror.lastSyncError !== null;
  return (
    <span
      className={cn('inline-flex flex-none', failed ? 'text-danger' : 'text-ink-faint')}
      title={failed ? `Sync failed: ${space.mirror.lastSyncError}` : 'Synced with a git repository'}
    >
      {failed ? <AlertTriangle size={13} aria-label="Sync failed" /> : <GitBranch size={13} aria-hidden="true" />}
    </span>
  );
}

/** What a space's row carries beside its name: the tile before it, the sync sign and the settings button after it. */
export interface SpaceRowParts {
  mark: ReactNode;
  actions: ReactNode;
}

export interface SpaceListProps {
  spaces: readonly ReachableSpace[];
  /** The one open space, or null when all are closed. */
  openId: string | null;
  /** The space that holds what is on screen. A closed one gets a dot. */
  currentId?: string | null;
  /** The space whose settings are on screen. */
  settingsId?: string | null;
  /** Whether to offer "New space" and the settings buttons. */
  mayManage: boolean;
  /** A closed space was clicked. */
  onEnter(space: ReachableSpace): void;
  /** The open space's own row was clicked. Only asked when the host draws no tree for it. */
  onLeave?(space: ReachableSpace): void;
  onSettings(space: ReachableSpace): void;
  onNew(): void;
  /**
   * The open space as the host draws it: its row and its tree. The host puts
   * `parts` on the row. Answer null when there is no tree to draw, and the
   * list draws a plain open row.
   */
  renderOpen?(space: ReachableSpace, parts: SpaceRowParts): ReactNode;
}

const ROW = 'group flex w-full items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-left text-ui transition-colors';
const ROW_TONE = (on: boolean) =>
  on ? 'bg-hover font-semibold text-ink' : 'text-ink-muted hover:bg-hover hover:text-ink';

/**
 * The spaces of one app, in its sidebar: every space listed, one open at a
 * time. Opening a space closes the one that was open, so the tree stays as
 * short as one space while the person still sees which spaces exist.
 *
 * It holds no state. The host says which space is open and answers a click.
 */
export function SpaceList({
  spaces,
  openId,
  currentId = null,
  settingsId = null,
  mayManage,
  onEnter,
  onLeave,
  onSettings,
  onNew,
  renderOpen,
}: SpaceListProps) {
  const partsOf = (space: ReachableSpace): SpaceRowParts => ({
    mark: <SpaceMark name={space.name} />,
    actions: (
      <>
        <SpaceSyncMark space={space} />
        {mayManage && (
          <IconButton
            size={18}
            title="Space settings"
            aria-label={`Settings of ${space.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onSettings(space);
            }}
          >
            <Settings size={13} />
          </IconButton>
        )}
      </>
    ),
  });

  return (
    <div data-testid="space-list" className="flex flex-col gap-px">
      <div className="flex items-center gap-1 px-2.5 pb-1.5 pt-3">
        <span className="text-label uppercase text-ink-faint">Spaces</span>
        {mayManage && (
          <span className="ml-auto flex items-center">
            <IconButton size={18} title="New space" aria-label="New space" onClick={onNew}>
              <Plus size={13} />
            </IconButton>
          </span>
        )}
      </div>
      {spaces.map((space) => {
        const open = space.id === openId;
        const parts = partsOf(space);
        const drawn = open ? renderOpen?.(space, parts) : null;
        if (drawn !== null && drawn !== undefined && drawn !== false) {
          return (
            <div key={space.id} data-space-row={space.id} data-space-open="true">
              {drawn}
            </div>
          );
        }
        return (
          <div
            key={space.id}
            data-space-row={space.id}
            data-space-open={open ? 'true' : 'false'}
            className={cn(ROW, ROW_TONE(settingsId === space.id || open))}
          >
            <button
              type="button"
              aria-expanded={open}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              onClick={() => (open ? onLeave?.(space) : onEnter(space))}
            >
              <span className="flex h-3.5 w-3.5 flex-none items-center justify-center text-ink-faint">
                <ChevronRight size={13} className={cn('transition-transform duration-150', open && 'rotate-90')} />
              </span>
              {parts.mark}
              <span className="truncate">{space.name}</span>
              {!open && currentId === space.id && (
                <span
                  className="h-1.5 w-1.5 flex-none rounded-full bg-accent"
                  title="What you are reading is in this space"
                />
              )}
            </button>
            <span className="flex flex-none items-center gap-0.5">{parts.actions}</span>
          </div>
        );
      })}
      {mayManage && (
        <button type="button" className={cn(ROW, ROW_TONE(false), 'text-ink-faint')} onClick={onNew}>
          <span className="flex h-3.5 w-3.5 flex-none items-center justify-center">
            <Plus size={13} aria-hidden="true" />
          </span>
          <span className="truncate">New space</span>
        </button>
      )}
    </div>
  );
}
