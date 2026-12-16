import { useId, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronUp, ExternalLink, UserPlus, Users } from 'lucide-react';
import { Badge, Banner, Button } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import { useAdmin } from '../../admin';
import { useLibrary, workspaceHasNoPlugins } from '../state/library-data';
import { LIBRARY_ROOT, pathForPlugin } from '../routes/library-paths';
import { adminNamesOf, ownersTextOf, primaryFolderOf } from '../utils/plugin-summary';
import { AlreadyReadableError, requestPluginAccess } from '../services/plugins.api';
import { useLibraryToast } from '../state/toast.context';
import { firstNames, joinNames } from '../utils/names';
import type { PluginEntry } from '../utils/plugin-entries';
import { useListPreview } from '../hooks/useListPreview';
import type { LibrarySort } from '../utils/skill-usage';
import { UsageCounts } from './UsageCounts';
import type { ItemAction } from './ItemActionsMenu';
import { EmptyStateAction } from './plugin-page-parts';
import { PluginIndexRow } from './PluginIndexRow';
import { LockGlyph } from './LockGlyph';
import { NewPluginDialog } from './NewPluginDialog';

/**
 * The Plugins band of a gallery page — the Library's one plugin renderer,
 * the row the all-plugins index drew, now heading Everything, Owned by me
 * and a team's page above the skill and tool cards. A row is a PLACE: it
 * opens the plugin's page (member view or locked, the page decides), or the
 * caller's own space for the row with no identity.
 *
 * What a row says is the index's grammar, unchanged: an Owner badge for a
 * plugin the caller manages; "Run by …" with the counts as meta when the
 * server vouches for it, the counts alone when only the catalog does; the
 * amber or orange count when something needs a person; Locked or Requested
 * for a plugin the caller is not in.
 *
 * `showCreate` is Everything's: the one page a person with no plugins is
 * guaranteed to land on, so it is where the app says how a plugin comes to
 * exist — for an administrator, on an untouched workspace, and only then
 * (`workspaceHasNoPlugins`, settled from both witnesses).
 */
export function PluginRows({
  entries,
  showCreate = false,
  sort = 'name',
  previewEnabled = true,
  onShare,
}: {
  entries: PluginEntry[];
  showCreate?: boolean;
  /** See `PluginItemSections`: the page's one sort, shared by both bands. */
  sort?: LibrarySort;
  /**
   * See `PluginItemSections`: the gallery turns this off while a search
   * holds the page, since a top list under a query is noise.
   */
  previewEnabled?: boolean;
  /**
   * Open Manage access on a plugin's primary folder, repo-relative — the
   * plugin page's `Share`, offered from its row. The dialog itself belongs to
   * the page (it is one dialog for the rows AND the cards), so the band only
   * says WHICH folder. Absent when the page cannot address folders yet, and
   * the rows then offer Subscribe or nothing at all rather than a verb that
   * would open on the wrong path.
   */
  onShare?(folder: string): void;
}) {
  const lib = useLibrary();
  const { pluginsLoading, pluginsError, pluginSummaries, reload, reloadPlugins, skillUsage, skillUsageLoading, skillUsageTimedOut } = lib;
  const { isAdmin } = useAdmin();
  const navigate = useNavigate();
  const toast = useLibraryToast();
  const [newPluginOpen, setNewPluginOpen] = useState(false);
  const listId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** Plugins this reader has asked to join since the page loaded. */
  const [justRequested, setJustRequested] = useState<readonly string[]>([]);

  /**
   * Ranking, not sorting-by-default: with counts in hand the band orders
   * itself by uses, ties in the alphabetical order `pluginEntriesFor` built.
   * A band still waiting for its answer, or answered late, keeps the catalog
   * order (a count that arrived after one second is a LABEL, not permission
   * to move rows the reader already read.
   */
  const rankByUsage = sort === 'most-used' && !!skillUsage?.countsByPlugin && !skillUsageTimedOut;
  const waitingForUsage = sort === 'most-used' && skillUsageLoading && entries.length > 0;

  /**
   * The band's preview, deferred while the ranking is: a collapsed list would
   * hide exactly the rows the answer will move. It also stays off while the
   * plugin index is still loading with no summaries in hand, so the rows the
   * catalog already proves are on screen and the loading note sits under
   * all of them. And it stays off while a search holds the page.
   * `useListPreview` keys on the location, so the deferral ends when usage
   * settles and the reader sees the ranked top at once, never a top that
   * reshuffles after expanding.
   */
  const preview = useListPreview(
    previewEnabled && !(pluginsLoading && pluginSummaries.length === 0) && !waitingForUsage,
    entries.filter((entry) => entry.name !== null).length,
  );
  const sortedEntries = rankByUsage && skillUsage?.countsByPlugin
    ? [...entries].sort((a, b) => (usageOf(b)?.uses ?? 0) - (usageOf(a)?.uses ?? 0))
    : entries;
  const shownEntries = preview && !preview.expanded
    ? sortedEntries.filter((entry) => entry.name !== null).slice(0, preview.limit)
    : sortedEntries;

  /** Usage belongs only on a row the reader can open: a member row, or a
   * catalog row the listing vouched for with `canRead`. A row the caller
   * cannot read gets no counts (what it is used for is not their business,
   * and the server never sent a number for it anyway. The ranking sorts by
   * the same read, so a count that reached the answer for a row the caller
   * cannot read moves no row and labels none. */
  function usageOf(entry: PluginEntry) {
    if (!skillUsage?.countsByPlugin || entry.name === null) return undefined;
    if (entry.summary ? entry.summary.canRead !== true : !entry.member) return undefined;
    return skillUsage.countsByPlugin.get(entry.name);
  }

  /**
   * The locked page's button, as a menu item. Identical wiring on purpose —
   * same call, same toast, same two answers — because a reader who subscribes
   * from the row and one who subscribes from the page have done the same
   * thing and must be told so in the same words.
   */
  async function subscribe(name: string) {
    const summary = pluginSummaries.find((g) => g.name === name);
    const admins = summary ? adminNamesOf(summary) : [];
    try {
      await requestPluginAccess(name);
      setJustRequested((names) => (names.includes(name) ? names : [...names, name]));
      toast(
        `Asked ${admins.length > 0 ? joinNames(firstNames(admins)) : 'the admins'}. You get its skills and tools once they grant access.`,
      );
      reloadPlugins();
    } catch (err) {
      // Access arrived between the page load and the click. Nothing went
      // wrong — the plugin is simply open now, so re-read and let the row
      // become a member's row.
      if (err instanceof AlreadyReadableError) {
        reload();
        reloadPlugins();
        return;
      }
      toast("Couldn't send that: try again.", 'danger');
    }
  }

  /**
   * What a row's `…` offers. Open is always there — it is the row's own click,
   * said in words, and it is what makes the menu a menu rather than a single
   * button. The second item is the whole point of the menu, and there are
   * three of it:
   *
   *  - SHARE, for a plugin the reader can read: the plugin page's Share, on
   *    the same primary folder. Ungated, like the page's — for a non-writer
   *    the dialog renders read-only, which is the honest answer to "who is
   *    this shared with?".
   *  - SUBSCRIBE, for one they cannot: the locked page's button.
   *  - REQUESTED, once they have asked — stated and not offered, exactly as
   *    the locked page replaces its button with the same word.
   *
   * A row with neither — the caller's own space, which is not a plugin, and a
   * plugin whose folder the page cannot address — gets no menu at all.
   */
  function actionsOf(entry: PluginEntry): ItemAction[] {
    const open: ItemAction = {
      label: 'Open',
      icon: <ExternalLink size={14} />,
      onSelect: () => openEntry(entry),
    };
    if (entry.name === null) return [];
    if (entry.member) {
      const folder = entry.summary ? primaryFolderOf(entry.summary) : null;
      if (!folder || !onShare) return [];
      return [
        open,
        { label: 'Share', icon: <Users size={14} />, onSelect: () => onShare(folder), separated: true },
      ];
    }
    const name = entry.name;
    const pending = entry.summary?.hasRequested === true || justRequested.includes(name);
    return [
      open,
      pending
        ? { label: 'Requested', icon: <UserPlus size={14} />, disabled: true, separated: true }
        : {
            label: 'Subscribe',
            icon: <UserPlus size={14} />,
            onSelect: () => void subscribe(name),
            separated: true,
          },
    ];
  }

  function openEntry(entry: PluginEntry) {
    navigate(entry.name === null ? `${LIBRARY_ROOT}/yours` : pathForPlugin(entry.name));
  }

  const offerCreate = showCreate && isAdmin && workspaceHasNoPlugins(lib);
  // Loading is the plugin REQUEST's state, never the rows': the caller's own
  // space is a row before any request answers, and on a first load the list
  // beneath it is not yet known — so the rows already in hand stay on
  // screen and the note sits under them. A reload with summaries already in
  // hand keeps showing them.
  const loading = pluginsLoading && pluginSummaries.length === 0;
  if (!offerCreate && !pluginsError && !loading && entries.length === 0) return null;

  function disclosure(atTop: boolean) {
    if (!preview) return null;
    return (
      <Button
        variant="quiet"
        size="sm"
        aria-expanded={preview.expanded}
        aria-controls={listId}
        trailingIcon={preview.expanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
        onClick={() => {
          if (atTop) headingRef.current?.focus({ preventScroll: true });
          preview.toggle();
        }}
      >
        {preview.expanded ? 'Show fewer plugins' : `Show all ${entries.filter((entry) => entry.name !== null).length} plugins`}
      </Button>
    );
  }

  return (
    <section className="mt-7">
      <div className="group/band mb-2.5 flex items-baseline gap-2">
        <h2 ref={headingRef} tabIndex={preview ? -1 : undefined} className="text-label uppercase text-ink-faint">Plugins</h2>
        {entries.length > 0 && (
          <span
            className={cn(
              'text-meta tabular-nums text-ink-faint',
              !preview && 'opacity-0 transition-opacity group-hover/band:opacity-100 group-focus-within/band:opacity-100',
            )}
          >
            {preview && !preview.expanded
              ? `${preview.limit} of ${entries.filter((entry) => entry.name !== null).length}`
              : entries.filter((entry) => entry.name !== null).length}
          </span>
        )}
        {preview?.expanded && <div className="ml-auto">{disclosure(true)}</div>}
      </div>

      {pluginsError && (
        <Banner role="alert" tone="danger" className="mb-3">
          {pluginsError}
          <button type="button" className="ml-3 font-semibold underline" onClick={reloadPlugins}>
            Try again
          </button>
        </Banner>
      )}

      {offerCreate && (
        <p className="mb-3 text-ui text-ink-faint">
          {"You're not in any plugins yet. "}
          <EmptyStateAction onClick={() => setNewPluginOpen(true)}>
            Create the first plugin
          </EmptyStateAction>
          {' to share skills and tools with your team.'}
        </p>
      )}

      {loading && <p className="mb-2 text-ui text-ink-faint">Loading plugins…</p>}
      {shownEntries.length > 0 && (
        <div id={listId} className="flex flex-col gap-1.5">
          {shownEntries.map((entry) => {
            const usage = usageOf(entry);
            return (
              <PluginIndexRow
                key={entry.name ?? ':yours'}
                label={entry.label}
                usage={usage && skillUsage ? <UsageCounts days={skillUsage.days} {...usage} /> : undefined}
                badge={badgesOf(entry)}
                {...describe(entry)}
                trailing={trailingOf(
                  entry,
                  entry.name !== null && justRequested.includes(entry.name),
                )}
                actions={actionsOf(entry)}
                onOpen={() => openEntry(entry)}
              />
            );
          })}
        </div>
      )}
      {preview && <div className="mt-2 flex justify-center">{disclosure(false)}</div>}

      {newPluginOpen && (
        <NewPluginDialog
          existing={[...new Set(pluginSummaries.map((g) => g.name))]}
          onClose={() => setNewPluginOpen(false)}
          onCreated={() => {
            reload();
            reloadPlugins();
          }}
        />
      )}
    </section>
  );
}

/**
 * Beside the label: `Owner` for a plugin the caller owns (`isOwner` — the
 * listing's owner-lists-only verdict; managing is not owning), and `Private`
 * for one whose access.md says of itself that it is — the file's own
 * frontmatter denies everyone and names only people. A personal space is
 * always the latter; it is also always the reader's, so its row carries the
 * mark on its own. Nothing when neither applies, so the row stays plain text.
 */
function badgesOf(entry: PluginEntry): ReactNode {
  const owner = entry.summary?.isOwner === true;
  const isPrivate = entry.name === null || entry.summary?.isPrivate === true;
  if (!owner && !isPrivate) return undefined;
  return (
    <>
      {owner && (
        <Badge tone="outline" size="xs" className="shrink-0 uppercase">
          Owner
        </Badge>
      )}
      {isPrivate && (
        <Badge tone="outline" size="xs" title="Private" className="shrink-0 uppercase">
          <LockGlyph className="size-2.5 shrink-0" />
          Private
        </Badge>
      )}
    </>
  );
}

function describe(entry: PluginEntry): { description: string; meta?: string } {
  const counts = countsText(entry.skillCount, entry.toolCount);
  if (entry.name === null) {
    return { description: 'Your sign-ins and the skills no plugin carries', meta: counts };
  }
  if (!entry.summary) return { description: counts };
  return { description: `Run by ${ownersTextOf(entry.summary)}`, meta: counts };
}

/**
 * The right edge of a row: for a member, the count of things that need a
 * person (orange outranks amber — members locked out of a skill outrank a
 * tool the reader has not set up); for everyone else, the one thing the row
 * can tell them that they did not already know — whether they have asked.
 */
function trailingOf(entry: PluginEntry, justRequested = false): ReactNode {
  if (entry.member) {
    return entry.attention > 0 ? (
      <Badge tone={entry.urgent ? 'urgent' : 'wait'} size="xs">
        {entry.attention}
      </Badge>
    ) : undefined;
  }
  return entry.summary?.hasRequested || justRequested ? (
    <Badge tone="wait" size="xs" title="Requested" className="uppercase">
      Requested
    </Badge>
  ) : (
    <Badge tone="outline" size="xs" title="Locked" className="uppercase">
      <LockGlyph className="size-2.5 shrink-0" />
      Locked
    </Badge>
  );
}

/**
 * `{n} skills · {n} tools`, fixed plural. Not an oversight: the spec's own
 * empty-plugin example reads `0 skills · 0 tools`, so this is a label for two
 * quantities rather than a sentence about them, and it stays the same width as
 * the row above it.
 */
function countsText(skills: number, tools: number): string {
  return `${skills} skills · ${tools} tools`;
}
