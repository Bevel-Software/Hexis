import { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { DEFAULT_BRANCH, type FileTreeEntry } from '@bevel-software/platform-shared';
import '../library.css';
import { useLibrary, type LibraryItem } from '../state/library-data';
import { urlForLibraryItem } from '../routes/library-paths';
import { spaceOfCataloguePath, spacesOfApp, useSpaces, type ReachableSpace } from '../../spaces';
import { ItemRow, ListHeading, SpaceCard } from './space-rows';
import { useWorkspace } from '../../workspace';
import { EVERYONE_TEAM, emptyMessageFor, filterLibraryItems, type LibraryFilter } from '../utils/status';
import { pluginEntriesFor } from '../utils/plugin-entries';
import { personalPluginName } from '../utils/personal-plugin';
import { Banner, TextField } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import { HEADER_BAND, PAGE_HEADER_TESTID, TITLE_INK_ROOM } from '../../../shared/theme/header';
import { ManageAccessDialog } from '../../access/components/ManageAccessDialog';
import { offersManageAccess } from '../../access';
import { useAdmin } from '../../admin';
import { CreatorWelcomePage } from '../../onboarding/components/CreatorWelcomePage';
import { PluginItemSections } from './plugin-page-parts';
import { PluginRows } from './PluginRows';
import { ManagedPluginRequests } from './ManagedPluginRequests';
import { PendingItemReview } from './PendingItemReview';

/**
 * The Library gallery — Everything (the root), Owned by me, and a team's
 * page: plugins as rows, then skills and tools as cards, under one search.
 *
 * This is CONTENT only: the sidebar, the flex shell and the data live in
 * `LibraryLayout` + `LibraryProvider` above it. The filter arrives as a prop
 * because the URL owns selection now — there is no `useState<LibraryFilter>`
 * anywhere, so a deep link, the back button and the sidebar can never disagree
 * about what is selected.
 *
 * Plugins head the page because they are where things live and who they are
 * for; the all-plugins index that used to be the root is this band. A team's
 * page is the same page sliced by the server's answer for that team — what
 * being in the group lets a person use — and never by anything the items
 * themselves claim.
 *
 * Two things it does not have, and won't:
 *
 *  - the LOADOUT. It came from a retired mock; the prototype has no such
 *    concept, and it was a documented client-side stub, so nothing persisted
 *    was lost. Its rail is now the plugin nav.
 *  - Skills / Integrations filter chips. Plugins are the structure, and a plugin
 *    owns its skills AND the tools they need, so splitting the catalog by kind
 *    showed a plugin's integrations detached from the reason they exist.
 */

/** The h1 names what the sidebar has selected, so the two never disagree. */
function headingFor(filter: LibraryFilter): string {
  switch (filter.kind) {
    case 'all':
      return 'Everything';
    case 'owned':
      return 'Owned by me';
    case 'ungrouped':
      return personalPluginName();
    case 'team':
      return filter.group;
    case 'group':
      return filter.plugin;
  }
}

export function LibraryPage({ filter }: { filter: LibraryFilter }) {
  const data = useLibrary();
  const { isAdmin, isAdminLoading = false } = useAdmin();
  const navigate = useNavigate();
  const { kbDirName } = useWorkspace();
  const [query, setQuery] = useState('');
  /** The proposal — skill or tool — being reviewed, if the reader opened one. */
  const [reviewing, setReviewing] = useState<LibraryItem | null>(null);
  /**
   * What the gallery's ONE access dialog is open on — the folder of whichever
   * card or row the reader chose Share from. One instance for both bands,
   * exactly as `SkillPage` keeps one for its title row and its request banner:
   * two dialogs would be two copies of the same state, and only one of them
   * can be open anyway.
   */
  const [manageTarget, setManageTarget] = useState<FileTreeEntry | null>(null);

  /**
   * A repo-relative folder as the access dialog addresses it — the same entry
   * the explorer's right-click hands over, and the same one the skill page
   * builds for its Share. Null until the KB directory has resolved: a
   * half-built path would manage the wrong folder, or the KB root, so a page
   * that does not have it yet offers no Share at all.
   */
  const folderTarget = useCallback(
    (folder: string): FileTreeEntry | null => {
      if (!kbDirName) return null;
      const entry: FileTreeEntry = {
        name: folder.split('/').pop() ?? folder,
        relativePath: `${kbDirName}/${folder}`,
        type: 'directory',
      };
      return offersManageAccess(entry) ? entry : null;
    },
    [kbDirName],
  );
  const shareFolder = useCallback(
    (folder: string) => setManageTarget(folderTarget(folder)),
    [folderTarget],
  );

  // With spaces, the sidebar lists spaces where it listed groups, and the
  // groups are a filter on Everything, beside the search. With no spaces
  // (none yet, or the list could not be read) the page is what it was.
  const { spaces: allSpaces } = useSpaces();
  const skillSpaces = useMemo(() => spacesOfApp(allSpaces, 'skills'), [allSpaces]);
  /** Everything and Owned by me list the spaces first, then every skill and tool as one flat list. */
  const bySpace = (filter.kind === 'all' || filter.kind === 'owned') && skillSpaces.length > 0;
  const [pickedGroup, setPickedGroup] = useState('');
  // A group that is no longer listed filters nothing.
  const group = bySpace && data.teams.some((t) => t.name === pickedGroup) ? pickedGroup : '';
  /** What the lists are sliced by: the page's own filter, narrowed to the chosen group. */
  const lens = useMemo<LibraryFilter>(
    () => (group && filter.kind === 'all' ? { kind: 'team', group } : filter),
    [group, filter],
  );
  /** The space each item lies in, by the item's id. An item in no space is not in the map. */
  const spaceOf = useMemo(() => {
    const map = new Map<string, ReachableSpace>();
    if (!bySpace) return map;
    for (const item of data.items) {
      const space = spaceOfCataloguePath(skillSpaces, item.path);
      if (space) map.set(item.id, space);
    }
    return map;
  }, [bySpace, data.items, skillSpaces]);

  const visible = useMemo(() => {
    const listed = filterLibraryItems(data.items, lens, query, data.teams);
    if (!bySpace || filter.kind !== 'owned') return listed;
    // Owned by me: what the person owns, and what lies in a space the person owns.
    const inOwnedSpace = filterLibraryItems(data.items, { kind: 'all' }, query, data.teams).filter(
      (item) => spaceOf.get(item.id)?.owned === true && !listed.includes(item),
    );
    const merged = [...listed, ...inOwnedSpace];
    // With a group chosen, only what the group can use.
    if (!group) return merged;
    const ofGroup = new Set(filterLibraryItems(data.items, { kind: 'team', group }, query, data.teams));
    return merged.filter((item) => ofGroup.has(item));
  }, [data.items, lens, query, data.teams, bySpace, filter.kind, spaceOf, group]);
  // The spaces listed. Owned by me lists the person's own. A chosen group
  // lists the spaces that hold something the group can use.
  const spacesShown = useMemo(() => {
    if (!bySpace) return [];
    const q = query.trim().toLowerCase();
    const holding = new Set(visible.map((item) => spaceOf.get(item.id)?.id));
    return skillSpaces.filter((space) => {
      if (filter.kind === 'owned' && !space.owned) return false;
      if (group) return holding.has(space.id);
      return !q || space.name.toLowerCase().includes(q) || space.description.toLowerCase().includes(q);
    });
  }, [bySpace, filter.kind, group, query, skillSpaces, visible, spaceOf]);
  /** How many skills and tools each space holds, proposals left out: they are not in the space yet. */
  const holds = useMemo(() => {
    const map = new Map<string, { skills: number; tools: number }>();
    for (const item of data.items) {
      const space = item.pending ? undefined : spaceOf.get(item.id);
      if (!space) continue;
      const counts = map.get(space.id) ?? { skills: 0, tools: 0 };
      if (item.kind === 'skill') counts.skills += 1;
      else counts.tools += 1;
      map.set(space.id, counts);
    }
    return map;
  }, [data.items, spaceOf]);
  const personalLabel = personalPluginName();
  const plugins = useMemo(
    () => pluginEntriesFor(data.items, data.pluginSummaries, lens, data.teams, query, personalLabel),
    [data.items, data.pluginSummaries, lens, data.teams, query, personalLabel],
  );
  const count = spacesShown.length + plugins.length + visible.length;
  // A team the server LISTED NOTHING LIKE is not a team — a stale link, a
  // renamed group — and the page says so instead of showing an empty slice
  // as fact. Only once the list has arrived, and only when it arrived: a
  // pending request has no list yet, and a failed one is "we could not
  // ask", which is not "there is no such team".
  const teamsSettled = filter.kind === 'team' && !data.teamsLoading && data.teamsError === null;
  const unknownTeam = teamsSettled && !data.teams.some((t) => t.name === filter.group);

  /**
   * Both kinds open a PAGE now — the skill page landed alongside the tool one.
   * A PROPOSAL is the exception, skill or tool alike: it has no page, because
   * both pages read the default branch and the file is not on it yet. Its card
   * opens the change request instead, which is the only thing there is to read
   * — and the reason a Proposed card can never be opened AS the thing.
   */
  function openItem(item: LibraryItem) {
    if (item.pending) {
      setReviewing(item);
      return;
    }
    if (kbDirName) navigate(urlForLibraryItem(kbDirName, item));
  }

  /**
   * An admin's empty catalog is a beginning, not a "nothing here": the page
   * the Library opens on offers the two smallest real starts — a plugin for a
   * team, a skill in their own space — instead of an empty gallery. Only once
   * both indexes have ANSWERED, and answered empty: a load still in flight,
   * or one that failed, is not an empty library. Members keep the gallery;
   * the shared structure is not theirs to make.
   */
  const catalogIsEmpty =
    !data.loading &&
    !data.pluginsLoading &&
    !data.error &&
    !data.pluginsError &&
    data.items.length === 0 &&
    data.pluginSummaries.length === 0;
  if (filter.kind === 'all' && isAdmin && !isAdminLoading && catalogIsEmpty) {
    return <CreatorWelcomePage />;
  }

  return (
    <>
      {/* The title bar, on the band the sidebar's header row is also on. The
          count and the org-wide note used to share a column with the heading
          INSIDE this row, which made the row as tall as whatever prose it was
          carrying — a height no other page could match. They read below it
          now, where they always looked like they were. */}
      <div data-testid={PAGE_HEADER_TESTID} className={cn(HEADER_BAND, 'gap-4')}>
        <h1 className={`min-w-0 truncate text-display font-semibold ${TITLE_INK_ROOM}`} title={headingFor(filter)}>
          {headingFor(filter)}
        </h1>
        {bySpace && (
          <select
            aria-label="Group"
            className="ml-auto h-[34px] flex-none rounded-md border border-line-strong bg-surface px-2 text-ui text-ink"
            value={group}
            onChange={(e) => setPickedGroup(e.target.value)}
          >
            <option value="">All groups</option>
            {data.teams.map((team) => (
              <option key={team.name} value={team.name}>
                {team.name}
              </option>
            ))}
          </select>
        )}
        {bySpace ? (
          <label className="flex h-[34px] w-60 flex-none items-center gap-2 rounded-md border border-line-strong bg-surface px-2.5 text-ink-faint focus-within:outline-2 focus-within:-outline-offset-1 focus-within:outline-accent">
            <Search size={14} aria-hidden="true" className="flex-none" />
            <input
              className="min-w-0 flex-1 border-0 bg-transparent text-ui text-ink outline-none placeholder:text-ink-faint"
              placeholder="Search"
              aria-label="Search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        ) : (
          <TextField
            className="ml-auto w-64 flex-none"
            placeholder="Search"
            aria-label="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
      </div>
      <p className="mt-0.5 text-ui text-ink-muted">
        {data.loading ? '…' : `${count} ${count === 1 ? 'item' : 'items'}`}
      </p>
      {/* Everyone is not a group but the organisation: say what the page
          holds, because the name alone reads like one more team. Only
          once the list has settled and names it — while it loads, or
          when it failed, the state below is the whole story. */}
      {filter.kind === 'team' && filter.group === EVERYONE_TEAM && teamsSettled && !unknownTeam && (
        <p className="mt-2 max-w-prose text-ui text-ink-muted">
          Org-wide: what every signed-in person and their agents can use, with no group or role needed.
        </p>
      )}

      {/* Somebody asking to join one of the plugins is the news on the page
          the Library opens on — the one place the ask is certain to be seen.
          Renders nothing when nothing pends. */}
      {filter.kind === 'all' && (
        <div className="mt-5 empty:mt-0">
          <ManagedPluginRequests />
        </div>
      )}

      <div className="mt-5" />

      {data.error ? (
        <Banner role="alert" tone="danger">
          {data.error}
          <button type="button" className="ml-3 font-semibold underline" onClick={data.reload}>
            Try again
          </button>
        </Banner>
      ) : data.loading ? (
        <div className="py-16 text-center text-ui text-ink-faint">Loading the library…</div>
      ) : filter.kind === 'team' && data.teamsLoading ? (
        <div className="py-16 text-center text-ui text-ink-faint">Loading teams…</div>
      ) : filter.kind === 'team' && data.teamsError ? (
        <Banner role="alert" tone="danger">
          {data.teamsError}
          <button type="button" className="ml-3 font-semibold underline" onClick={data.reloadPlugins}>
            Try again
          </button>
        </Banner>
      ) : unknownTeam ? (
        <div className="py-16 text-center text-ui text-ink-faint">
          {`There's no team called ${filter.kind === 'team' ? filter.group : ''}.`}
        </div>
      ) : bySpace ? (
        <div className="pb-14">
          <section aria-label="Spaces" className="mb-6">
            <ListHeading count={spacesShown.length}>Spaces</ListHeading>
            {spacesShown.length === 0 ? (
              <p className="text-ui text-ink-muted">No space matches.</p>
            ) : (
              spacesShown.map((space) => {
                const counts = holds.get(space.id);
                return <SpaceCard key={space.id} space={space} skills={counts?.skills ?? 0} tools={counts?.tools ?? 0} />;
              })
            )}
          </section>
          {/* A plugin is how skills and tools reach a group, and the way to a person's own plugin. */}
          <PluginRows
            entries={plugins}
            showCreate={filter.kind === 'all'}
            onShare={kbDirName ? shareFolder : undefined}
          />
          <section aria-label="Skills and tools" className="mt-6">
            <ListHeading count={visible.length}>Skills and tools</ListHeading>
            {visible.length === 0 ? (
              <p className="text-ui text-ink-muted">{emptyMessageFor(lens, query)}</p>
            ) : (
              visible.map((item) => (
                <ItemRow key={item.id} item={item} spaceName={spaceOf.get(item.id)?.name ?? null} onOpen={openItem} />
              ))
            )}
          </section>
        </div>
      ) : (
        <div className="pb-14">
          <PluginRows
            entries={plugins}
            showCreate={filter.kind === 'all'}
            onShare={kbDirName ? shareFolder : undefined}
          />
          {visible.length === 0 && plugins.length === 0 ? (
            <div className="py-16 text-center text-ui text-ink-faint">
              {emptyMessageFor(lens, query)}
            </div>
          ) : (
            // Skills and tools, split — the same two bands a plugin page has.
            // One undifferentiated grid made you read every card's body to learn
            // what kind of thing it was; the heading does that now, once, for a
            // whole band. A band with nothing in it is dropped rather than shown
            // empty: this is a search result, not an inventory of what could be.
            <PluginItemSections
              skillItems={visible.filter((i) => i.kind === 'skill')}
              toolItems={visible.filter((i) => i.kind === 'integration')}
              onOpen={openItem}
              // A skill's rules live on its own folder — the same folder the
              // skill page's Share opens. Tools get none: access to a tool is
              // decided at the plugin that carries it.
              onShare={kbDirName ? (item) => shareFolder(item.path) : undefined}
              hideEmpty
              emptySkills=""
            />
          )}
        </div>
      )}

      {manageTarget && (
        <ManageAccessDialog
          // Keyed on the path, so retargeting at an ancestor remounts it
          // against that folder — the explorer's arrangement exactly.
          key={manageTarget.relativePath}
          // The Library speaks the DEFAULT branch: the gallery lists what is
          // on it, so the rules it shares are edited where it read them,
          // whatever branch the ambient workspace happens to be on. Same
          // choice the skill page's Share makes.
          workspaceId={encodeURIComponent(DEFAULT_BRANCH)}
          entry={manageTarget}
          onManageAncestor={setManageTarget}
          onClose={() => {
            setManageTarget(null);
            // Granting can change what the reader — or a plugin's members —
            // can see, so both witnesses are re-read: the catalog and the
            // plugin index.
            data.reload();
            data.reloadPlugins();
          }}
        />
      )}

      {reviewing && (
        <PendingItemReview
          item={reviewing}
          onClose={() => setReviewing(null)}
          onResolved={() => {
            setReviewing(null);
            // The proposal — skill or tool alike — leaves the review shelf and
            // joins the catalog by the same reload: one load answers both, so
            // the card cannot appear twice in the frame between them.
            data.reload();
          }}
        />
      )}
    </>
  );
}
