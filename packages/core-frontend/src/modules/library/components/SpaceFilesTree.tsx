import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { cn } from '../../../lib/utils';
import { addressInSpace, spaceLabel, useSpaceLocation, type ReachableSpace } from '../../spaces';
import { useAddressedFile } from '../../workspace';
import type { SpaceRowParts } from '../../spaces/components/SpaceList';
import { useSpaceFiles } from '../hooks/useSpaceFiles';
import { kindOfEntry } from '../utils/row-kind';
import { KindIcon } from './space-rows';

const ROW = 'flex w-full items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-left text-ui transition-colors';
const TONE = (current: boolean) =>
  current ? 'bg-hover font-semibold text-ink' : 'text-ink-muted hover:bg-hover hover:text-ink';
/** The tree's indent, as the file tree's: `10 + depth * 13`. */
const indent = (depth: number) => 10 + depth * 13;

function Caret({ open, show = true }: { open?: boolean; show?: boolean }) {
  return (
    <span className="flex h-3.5 w-3.5 flex-none items-center justify-center text-ink-faint">
      {show && <ChevronRight size={13} className={cn('transition-transform duration-150', open && 'rotate-90')} />}
    </span>
  );
}

/**
 * The open space of Skills & Tools as a tree, while the workspace on screen
 * is of another repository than the space's: its folders and files as they
 * lie, each with an icon for what it is (a skill, a tool, a folder, a plain
 * file). A file opens on the space's own branch.
 *
 * It only reads. The sidebar moves the workspace to the open space and then
 * draws the tree that edits (`LibraryLayout`); this one shows until the
 * workspace is there, and for as long as unsaved text holds it back.
 */
export function SpaceFilesTree({ space, parts }: { space: ReachableSpace; parts: SpaceRowParts }) {
  const files = useSpaceFiles(space);
  const [open, setOpen] = useState(true);
  const children = files.state === 'ready' ? (files.folder?.children ?? []) : [];
  // The path inside this space of the file the address names, by its id or
  // its path, when it names this space. Read once here, not in every row.
  const here = useSpaceLocation();
  const addressed = useAddressedFile();
  const root = files.state === 'ready' ? files.root : null;
  const shownInside =
    root !== null && here?.space.id === space.id && addressed.path.startsWith(`${root}/`)
      ? addressed.path.slice(root.length + 1)
      : null;

  return (
    <div data-testid={`space-tree-${space.id}`}>
      <div className={cn(ROW, TONE(parts.current), 'group')}>
        <button
          type="button"
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          onClick={() => setOpen((was) => !was)}
        >
          <Caret open={open} />
          {parts.mark}
          <span className="truncate font-semibold text-ink">{spaceLabel(space)}</span>
        </button>
        <span className="flex shrink-0 items-center gap-0.5">{parts.actions}</span>
      </div>
      {open &&
        (files.state === 'loading' ? (
          <Note>Loading…</Note>
        ) : files.state === 'failed' ? (
          <div className={cn(ROW, 'text-ink-faint')} style={{ paddingLeft: indent(1) }}>
            <Caret show={false} />
            <span className="min-w-0 flex-1 truncate">The files could not be read.</span>
            <button type="button" className="flex-none font-semibold underline" onClick={files.retry}>
              Try again
            </button>
          </div>
        ) : children.length === 0 ? (
          <Note>Empty</Note>
        ) : (
          children.map((child) => (
            <Node key={child.relativePath} entry={child} depth={1} space={space} root={files.root} shownInside={shownInside} />
          ))
        ))}
    </div>
  );
}

function Note({ children }: { children: string }) {
  return (
    <div className={cn(ROW, 'text-ink-faint')} style={{ paddingLeft: indent(1) }}>
      <Caret show={false} />
      <span className="truncate">{children}</span>
    </div>
  );
}

/**
 * One row of the tree. `root` is the workspace path of the space's folder:
 * an entry's path below it is its path inside the space, which is what its
 * address is made of. `shownInside` is that path for the file on screen.
 */
function Node({
  entry,
  depth,
  space,
  root,
  shownInside,
}: {
  entry: FileTreeEntry;
  depth: number;
  space: ReachableSpace;
  root: string;
  shownInside: string | null;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const kind = kindOfEntry(entry);
  const inside = entry.relativePath.slice(root.length + 1);

  if (entry.type === 'directory') {
    const within = shownInside !== null && shownInside.startsWith(`${inside}/`);
    // Until the person folds it one way or the other, the folder that holds the page on screen is open.
    const shown = open ?? within;
    return (
      <div>
        <button
          type="button"
          aria-expanded={shown}
          title={kind === 'skill' ? 'Skill' : undefined}
          className={cn(ROW, TONE(false))}
          style={{ paddingLeft: indent(depth) }}
          onClick={() => setOpen(!shown)}
        >
          <Caret open={shown} />
          <KindIcon kind={kind} size={13} />
          <span className="truncate">{entry.name}</span>
        </button>
        {shown &&
          (entry.children ?? []).map((child) => (
            <Node key={child.relativePath} entry={child} depth={depth + 1} space={space} root={root} shownInside={shownInside} />
          ))}
      </div>
    );
  }

  const current = shownInside === inside;
  return (
    <Link
      to={addressInSpace(space, inside)}
      aria-current={current ? 'page' : undefined}
      title={kind === 'tool' ? 'Tool' : undefined}
      className={cn(ROW, TONE(current))}
      style={{ paddingLeft: indent(depth) }}
    >
      <Caret show={false} />
      <KindIcon kind={kind} size={13} />
      <span className="truncate">{entry.name}</span>
    </Link>
  );
}
