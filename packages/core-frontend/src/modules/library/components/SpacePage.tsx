import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Settings } from 'lucide-react';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import '../library.css';
import { Banner, Button, TextField } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import { HEADER_BAND, PAGE_HEADER_TESTID, TITLE_INK_ROOM } from '../../../shared/theme/header';
import { checkoutRoot, findEntryByPath, getOrCreateWorkspace, kbFileUrl, useWorkspace } from '../../workspace';
import {
  cataloguePrefixOf,
  folderHolds,
  isInFirstRepository,
  spaceRootPath,
  useSpaceSettingsLink,
  useSpaces,
  type ReachableSpace,
} from '../../spaces';
import { SpaceMark, SpaceSyncMark } from '../../spaces/components/SpaceList';
import { useLibrary, type LibraryItem } from '../state/library-data';
import { decodePluginSegment, urlForLibraryItem } from '../routes/library-paths';
import { filterLibraryItems } from '../utils/status';
import { pluginEntriesFor } from '../utils/plugin-entries';
import { personalPluginName } from '../utils/personal-plugin';
import { PluginItemSections } from './plugin-page-parts';
import { PluginRows } from './PluginRows';

/**
 * One space of Skills & Tools: what is in it.
 *
 * A space has no fixed folders. A skill, a tool or a plugin is found by what
 * it is, wherever it lies in the space. For a space kept with the content
 * the deployment was set up with, the page is the catalogue's slice of the
 * space's folder. A space kept in a repository of its own shows the same
 * slice, and its files below: the library's pages for making a skill or a
 * tool work in the first repository, so there a person adds a file.
 */
export function SpacePage() {
  const { space: raw = '' } = useParams<{ space: string }>();
  const id = decodePluginSegment(raw);
  const { spaces, mayManage, loading } = useSpaces();
  const settings = useSpaceSettingsLink();
  const [query, setQuery] = useState('');
  const space = spaces.find((s) => s.app === 'skills' && s.id === id) ?? null;

  if (!space) {
    return (
      <div className="py-16 text-center text-ui text-ink-faint">
        {loading ? 'Loading the space…' : 'There is no such space, or you may not open it.'}
      </div>
    );
  }

  return (
    <>
      <div data-testid={PAGE_HEADER_TESTID} className={cn(HEADER_BAND, 'gap-3')}>
        <SpaceMark name={space.name} />
        <h1 className={`min-w-0 truncate text-display font-semibold ${TITLE_INK_ROOM}`} title={space.name}>
          {space.name}
        </h1>
        <SpaceSyncMark space={space} />
        <TextField
          className="ml-auto w-64 flex-none"
          placeholder="Search"
          aria-label="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {mayManage && (
          <Button variant="outline" leadingIcon={<Settings size={14} />} onClick={() => settings.open(space.id)}>
            Space settings
          </Button>
        )}
      </div>
      <CatalogueSlice space={space} query={query} />
      {!isInFirstRepository(space) && (
        // Keyed by the space: another space's files are another request.
        <SpaceFiles key={space.id} space={space} query={query} />
      )}
    </>
  );
}

/** The plugins, skills and tools of the catalogue that lie in the space. */
function CatalogueSlice({ space, query }: { space: ReachableSpace; query: string }) {
  const data = useLibrary();
  const navigate = useNavigate();
  const { kbDirName } = useWorkspace();
  const personalLabel = personalPluginName();
  // The catalogue names an item of the first repository by its path there,
  // and an item of a space kept elsewhere by the space's name and the path
  // inside it.
  const holder = isInFirstRepository(space) ? space.folder : cataloguePrefixOf(space);
  const items = useMemo(
    () =>
      filterLibraryItems(data.items, { kind: 'all' }, query, data.teams).filter(
        // A proposal is not in the space yet.
        (item) => !item.pending && folderHolds(holder, item.path),
      ),
    [data.items, data.teams, query, holder],
  );
  const plugins = useMemo(
    () =>
      pluginEntriesFor(data.items, data.pluginSummaries, { kind: 'all' }, data.teams, query, personalLabel).filter(
        (entry) => entry.summary?.folders.some((folder) => folderHolds(holder, folder)) ?? false,
      ),
    [data.items, data.pluginSummaries, data.teams, query, personalLabel, holder],
  );
  const count = plugins.length + items.length;
  const open = (item: LibraryItem) => {
    if (kbDirName) navigate(urlForLibraryItem(kbDirName, item));
  };

  if (data.error) {
    return (
      <Banner role="alert" tone="danger" className="mt-5">
        {data.error}
        <button type="button" className="ml-3 font-semibold underline" onClick={data.reload}>
          Try again
        </button>
      </Banner>
    );
  }
  if (data.loading) return <div className="py-16 text-center text-ui text-ink-faint">Loading the space…</div>;
  return (
    <>
      <p className="mt-0.5 text-ui text-ink-muted">{`${count} ${count === 1 ? 'item' : 'items'}`}</p>
      <div className="mt-5 pb-14">
        <PluginRows entries={plugins} />
        {count === 0 ? (
          <div className="py-16 text-center text-ui text-ink-faint">
            {query.trim() ? 'Nothing here matches yet.' : 'This space has no skills or tools yet.'}
          </div>
        ) : (
          <PluginItemSections
            skillItems={items.filter((i) => i.kind === 'skill')}
            toolItems={items.filter((i) => i.kind === 'integration')}
            onOpen={open}
            hideEmpty
            emptySkills=""
          />
        )}
      </div>
    </>
  );
}

/** Every file below `entry`, in tree order. */
function filesBelow(entry: FileTreeEntry): FileTreeEntry[] {
  return (entry.children ?? []).flatMap((child) => (child.type === 'directory' ? filesBelow(child) : [child]));
}

type Files = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; root: string; files: FileTreeEntry[] };

/** The files of a space the catalogue does not read yet, each opening as a file. */
function SpaceFiles({ space, query }: { space: ReachableSpace; query: string }) {
  const [files, setFiles] = useState<Files>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getOrCreateWorkspace(space.defaultBranch)
      .then(({ workspace, fileTree }) => {
        if (cancelled) return;
        const checkout = checkoutRoot(fileTree, workspace.kbDirName);
        const root = spaceRootPath(space, workspace.kbDirName);
        const folder = checkout ? findEntryByPath(checkout, root) : null;
        setFiles({ state: 'ready', root, files: folder ? filesBelow(folder) : [] });
      })
      .catch(() => {
        if (!cancelled) setFiles({ state: 'failed' });
      });
    return () => {
      cancelled = true;
    };
    // Read again when the list of spaces was (a change, or the person came back to the tab) and on a retry.
  }, [space, attempt]);

  if (files.state === 'loading') return <div className="py-16 text-center text-ui text-ink-faint">Loading the space…</div>;
  if (files.state === 'failed') {
    return (
      <Banner role="alert" tone="danger" className="mt-5">
        The files of this space could not be read.
        <button
          type="button"
          className="ml-3 font-semibold underline"
          onClick={() => {
            setFiles({ state: 'loading' });
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </Banner>
    );
  }
  const q = query.trim().toLowerCase();
  const below = (file: FileTreeEntry) => file.relativePath.slice(files.root.length + 1);
  const shown = files.files.filter((file) => !q || below(file).toLowerCase().includes(q));
  return (
    <>
      <h2 className="text-ui font-semibold text-ink">Files</h2>
      <p className="mt-0.5 text-ui text-ink-muted">
        {`${shown.length} ${shown.length === 1 ? 'file' : 'files'}. A space has no fixed folders: add a skill or a tool anywhere in it.`}
      </p>
      <div className="mt-3 flex flex-col gap-1 pb-14">
        {shown.length === 0 ? (
          <div className="py-16 text-center text-ui text-ink-faint">
            {q ? 'Nothing here matches yet.' : 'This space is empty.'}
          </div>
        ) : (
          shown.map((file) => (
            <Link
              key={file.relativePath}
              to={kbFileUrl(space.defaultBranch, file.relativePath)}
              className="truncate rounded-md border border-line bg-surface px-3.5 py-2 text-ui text-ink transition-colors hover:border-line-strong hover:bg-surface-hover"
            >
              {below(file)}
            </Link>
          ))
        )}
      </div>
    </>
  );
}
