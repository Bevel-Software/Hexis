import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Settings } from 'lucide-react';
import { PLUGINS_DIR, type FileTreeEntry } from '@bevel-software/platform-shared';
import '../library.css';
import { Banner, Button, TextField } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import { HEADER_BAND, PAGE_HEADER_TESTID, TITLE_INK_ROOM } from '../../../shared/theme/header';
import { useWorkspace } from '../../workspace';
import {
  addressInSpace,
  cataloguePrefixOf,
  folderHolds,
  isInFirstRepository,
  useSpaceSettingsLink,
  useSpaces,
  type ReachableSpace,
} from '../../spaces';
import { SpaceMark } from '../../spaces/components/SpaceList';
import { SpaceSourcePill } from '../../spaces/components/space-parts';
import { useLibrary, type LibraryItem } from '../state/library-data';
import { urlForLibraryItem } from '../routes/library-paths';
import { filterLibraryItems } from '../utils/status';
import { pluginEntriesFor } from '../utils/plugin-entries';
import { personalPluginName } from '../utils/personal-plugin';
import { kindOfEntry } from '../utils/row-kind';
import { useSpaceFiles } from '../hooks/useSpaceFiles';
import { PluginRows } from './PluginRows';
import { NewPluginDialog } from './NewPluginDialog';
import { EmptyStateAction } from './plugin-page-parts';
import { ItemRow, KindIcon, ListHeading } from './space-rows';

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
export function SpacePage({ space }: { space: ReachableSpace }) {
  const { mayManage } = useSpaces();
  const settings = useSpaceSettingsLink();
  const [query, setQuery] = useState('');

  return (
    <>
      <div data-testid={PAGE_HEADER_TESTID} className={cn(HEADER_BAND, 'gap-3')}>
        <SpaceMark name={space.name} />
        <h1 className={`min-w-0 truncate text-display font-semibold ${TITLE_INK_ROOM}`} title={space.name}>
          {space.name}
        </h1>
        <SpaceSourcePill space={space} mirrorsOnly />
        <TextField
          className="ml-auto h-[34px] w-60 flex-none py-0"
          placeholder="Search"
          aria-label="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {mayManage && (
          <Button variant="outline" size="sm" leadingIcon={<Settings size={14} />} onClick={() => settings.open(space.id)}>
            Space settings
          </Button>
        )}
      </div>
      {space.description && <p className="mt-0.5 max-w-prose text-ui text-ink-muted">{space.description}</p>}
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
  const [makingPlugin, setMakingPlugin] = useState(false);
  // Where a plugin made from this page goes, or null when none can be made
  // here. A plugin is a folder under `Plugins/` of the content the deployment
  // was set up with: that is the one place the server makes one. So the offer
  // is for a space that is that folder, or a folder below it, and for no
  // other space. Closed until the plugin list has answered: an unknown list
  // is not an empty one.
  const pluginParent =
    isInFirstRepository(space) && folderHolds(PLUGINS_DIR, space.folder) && !data.pluginsLoading && !data.pluginsError
      ? space.folder.slice(PLUGINS_DIR.length + 1)
      : null;
  // Only in a space with nothing in it yet: the first thing is said in words.
  const offerPlugin = pluginParent !== null && count === 0 && !query.trim();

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
      <div className="mt-5 pb-8">
        <PluginRows entries={plugins} />
        <section aria-label="Skills and tools">
          <ListHeading count={items.length}>Skills and tools</ListHeading>
          {items.length === 0 ? (
            <p className="text-ui text-ink-muted">
              {query.trim() ? 'Nothing here matches yet.' : 'This space has no skills or tools yet.'}
              {offerPlugin && (
                <>
                  {' '}
                  <EmptyStateAction onClick={() => setMakingPlugin(true)}>Create a plugin</EmptyStateAction>
                  {' to share skills and tools with your team.'}
                </>
              )}
            </p>
          ) : (
            // Every row is in this space: only what it is needs saying.
            items.map((item) => <ItemRow key={item.id} item={item} spaceName={null} onOpen={open} />)
          )}
        </section>
      </div>
      {makingPlugin && pluginParent !== null && (
        <NewPluginDialog
          existing={[...new Set(data.pluginSummaries.map((plugin) => plugin.name))]}
          parent={pluginParent}
          onClose={() => setMakingPlugin(false)}
          onCreated={() => {
            data.reload();
            data.reloadPlugins();
          }}
        />
      )}
    </>
  );
}

/** Every file below `entry`, in tree order. */
function filesBelow(entry: FileTreeEntry): FileTreeEntry[] {
  return (entry.children ?? []).flatMap((child) => (child.type === 'directory' ? filesBelow(child) : [child]));
}

/** The files of a space kept in a repository of its own, each opening as a file. */
function SpaceFiles({ space, query }: { space: ReachableSpace; query: string }) {
  const files = useSpaceFiles(space);

  if (files.state === 'loading') return <div className="py-16 text-center text-ui text-ink-faint">Loading the space…</div>;
  if (files.state === 'failed') {
    return (
      <Banner role="alert" tone="danger" className="mt-5">
        The files of this space could not be read.
        <button type="button" className="ml-3 font-semibold underline" onClick={files.retry}>
          Try again
        </button>
      </Banner>
    );
  }
  const q = query.trim().toLowerCase();
  const below = (file: FileTreeEntry) => file.relativePath.slice(files.root.length + 1);
  const all = files.folder ? filesBelow(files.folder) : [];
  const shown = all.filter((file) => !q || below(file).toLowerCase().includes(q));
  return (
    <section aria-label="Files" className="pb-14">
      <ListHeading count={shown.length}>Files</ListHeading>
      <p className="mb-3 text-detail text-ink-muted">A space has no fixed folders: add a skill or a tool anywhere in it.</p>
      {shown.length === 0 ? (
        <p className="text-ui text-ink-muted">{q ? 'Nothing here matches yet.' : 'This space is empty.'}</p>
      ) : (
        shown.map((file) => (
          <Link
            key={file.relativePath}
            to={addressInSpace(space, below(file))}
            className="mb-1 flex items-center gap-3 rounded-lg border border-line bg-surface px-3.5 py-2 text-ui text-ink transition-colors hover:border-line-strong hover:bg-surface-hover"
          >
            <KindIcon kind={kindOfEntry(file)} />
            <span className="min-w-0 flex-1 truncate">{below(file)}</span>
          </Link>
        ))
      )}
    </section>
  );
}
