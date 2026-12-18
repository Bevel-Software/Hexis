import { useState, type DragEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ChevronRight, GitBranch, Plus, Settings } from 'lucide-react';
import { IconButton } from '../../../shared/components';
import { cn, formatRelativeTime } from '../../../lib/utils';
import { spaceLabel, type SpaceSummary } from '../services/spaces.api';
import { repositoryLabel } from '../utils/mirror-sync';
import { mayChangeSpace, type ReachableSpace } from '../utils/space-location';

/** A space's mark: its first letter on a tile. */
export function SpaceMark({ name, size = 'sm' }: { name: string; size?: 'sm' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex flex-none items-center justify-center border border-line-strong bg-surface font-bold text-ink-muted',
        size === 'lg' ? 'h-12 w-12 rounded-lg text-xl' : 'h-[22px] w-[22px] rounded-xs text-meta',
      )}
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

/** For a mirror: a small sign that the space is synced with a repository, red when the last sync failed. */
export function SpaceSyncMark({ space }: { space: Pick<SpaceSummary, 'mirror'> }) {
  const mirror = space.mirror;
  if (!mirror) return null;
  const failed = mirror.lastSyncError !== null;
  const repository = repositoryLabel(mirror.url);
  const state = failed
    ? `Sync failed: ${mirror.lastSyncError}`
    : mirror.lastSyncAt
      ? `Synced ${formatRelativeTime(mirror.lastSyncAt)}`
      : 'Not synced yet';
  return (
    <span
      className={cn('inline-flex flex-none', failed ? 'text-danger' : 'text-ink-faint')}
      title={`${state} · ${repository}`}
    >
      {failed ? <AlertTriangle size={13} aria-label="Sync failed" /> : <GitBranch size={13} aria-hidden="true" />}
    </span>
  );
}

/** What a space's row carries beside its name: the tile before it, the sync sign and the settings button after it. */
export interface SpaceRowParts {
  mark: ReactNode;
  actions: ReactNode;
  /** The space's settings are on screen: its row is the current one. */
  current: boolean;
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
  /** A space the host draws no tree for was right-clicked, at this point of the window. */
  onMenu?(space: ReachableSpace, at: { x: number; y: number }): void;
  /** Files were dropped on a space the host draws no tree for. Read the drop before returning. */
  onFilesDropped?(space: ReachableSpace, e: DragEvent): void;
  /**
   * The open space as the host draws it: its row and its tree. The host puts
   * `parts` on the row. Answer null when there is no tree to draw, and the
   * list draws a plain open row.
   */
  renderOpen?(space: ReachableSpace, parts: SpaceRowParts): ReactNode;
  /** The address that makes the person's own space of this app. Offered while the list holds none of theirs. */
  newPersonal?: string;
}

const ROW = 'group flex w-full items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-left text-ui transition-colors';
const ROW_TONE = (on: boolean) =>
  on ? 'bg-hover font-semibold text-ink' : 'text-ink-muted hover:bg-hover hover:text-ink';

/**
 * The spaces of one app, in its sidebar: every space listed, one open at a
 * time. Opening a space closes the one that was open, so the tree stays as
 * short as one space while the person still sees which spaces exist.
 *
 * The host says which space is open and answers a click, a right-click and
 * a drop of files. All the list keeps is which row files are held over.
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
  onMenu,
  onFilesDropped,
  renderOpen,
  newPersonal,
}: SpaceListProps) {
  const [filesOver, setFilesOver] = useState<string | null>(null);
  /** Files from the person's computer, not a row of the tree being moved. */
  const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const partsOf = (space: ReachableSpace): SpaceRowParts => ({
    mark: <SpaceMark name={spaceLabel(space)} />,
    current: settingsId === space.id,
    actions: (
      <>
        <SpaceSyncMark space={space} />
        {mayChangeSpace(space, mayManage) && (
          <IconButton
            size={22}
            title="Space settings"
            aria-label={`Settings of ${spaceLabel(space)}`}
            // Only while the row is pointed at or holds the focus, and while the settings are open.
            // Out of the row otherwise, so a long name has the room.
            className={cn(
              'group-focus-within:inline-flex group-hover:inline-flex',
              settingsId === space.id ? 'inline-flex' : 'hidden',
            )}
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
            <IconButton size={22} title="New space" aria-label="New space" onClick={onNew}>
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
            className={cn(ROW, ROW_TONE(parts.current), filesOver === space.id && 'bg-hover text-ink ring-1 ring-accent/40')}
            onContextMenu={
              onMenu &&
              ((e) => {
                e.preventDefault();
                e.stopPropagation();
                onMenu(space, { x: e.clientX, y: e.clientY });
              })
            }
            onDragOver={
              onFilesDropped &&
              ((e) => {
                if (!carriesFiles(e)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                setFilesOver(space.id);
              })
            }
            onDragLeave={onFilesDropped && (() => setFilesOver(null))}
            onDrop={
              onFilesDropped &&
              ((e) => {
                if (!carriesFiles(e)) return;
                e.preventDefault();
                e.stopPropagation();
                setFilesOver(null);
                onFilesDropped(space, e);
              })
            }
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
              <span className="truncate font-semibold text-ink">{spaceLabel(space)}</span>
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
        <button type="button" className={cn(ROW, ROW_TONE(false), 'mt-1')} onClick={onNew}>
          <span className="flex h-3.5 w-3.5 flex-none items-center justify-center">
            <Plus size={13} aria-hidden="true" />
          </span>
          <span className="truncate">New space</span>
        </button>
      )}
      {newPersonal && !spaces.some((space) => space.kind === 'personal' && space.owned) && (
        <Link to={newPersonal} data-testid="new-personal-space" className={cn(ROW, ROW_TONE(false), 'mt-1')}>
          <span className="flex h-3.5 w-3.5 flex-none items-center justify-center">
            <Plus size={13} aria-hidden="true" />
          </span>
          <span className="truncate">New personal space</span>
        </Link>
      )}
    </div>
  );
}
