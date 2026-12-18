import { useId, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Box, Check, GitBranch, RefreshCw, Users } from 'lucide-react';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { Badge, Banner, Button, TextField, useConfirm } from '../../../shared/components';
import { cn, formatRelativeTime } from '../../../lib/utils';
import { useWorkspace } from '../../workspace';
import { ManageAccessDialog } from '../../access/components/ManageAccessDialog';
import {
  removeSpace,
  syncSpace,
  spaceLabel,
  updateSpace,
  type SpaceApp,
  type SpaceSummary,
  type UpdateSpaceRequest,
} from '../services/spaces.api';
import { useSpaces } from '../state/spaces-context';
import { useSpaceLocation } from '../hooks/useSpaceLocation';
import { addressInSpace } from '../utils/space-address';
import { isReachable, mayChangeSpace, spaceRootPath, type ReachableSpace } from '../utils/space-location';
import { DeletedFiles } from './DeletedFiles';
import { MirrorSyncFields, Optional, SPACE_INPUT, SPACE_SELECT, SpaceFieldRow } from './MirrorSyncFields';
import { DEFAULT_MIRROR_SYNC, tokenWasRefused, type MirrorSync } from '../utils/mirror-sync';
import { SpaceMark } from './SpaceList';
import { ChoiceCard, SpaceLine, SpaceSourcePill } from './space-parts';

export interface SpaceSettingsPageProps {
  spaceId: string;
  /** Leave the settings: back to the page behind them. */
  onClose(): void;
  /** The space was removed. The host goes somewhere that still exists. */
  onRemoved(): void;
}

/**
 * A space's settings: its name, description and app, where its content is
 * kept, how a mirror syncs, who may open it (the Share button opens the
 * access dialog on the space's root folder), and removing it.
 *
 * For a person who may manage spaces, and for a personal space its owner.
 * Anyone else who follows a link here reads why not.
 */
export function SpaceSettingsPage({ spaceId, onClose, onRemoved }: SpaceSettingsPageProps) {
  const { spaces, mayManage, loading } = useSpaces();
  const space = spaces.find((s) => s.id === spaceId) ?? null;
  if (loading) return <p className="py-16 text-center text-ui text-ink-faint">Loading the space…</p>;
  if (!space) return <Notice onClose={onClose}>There is no such space, or you may not open it.</Notice>;
  if (!mayChangeSpace(space, mayManage)) {
    if (space.kind === 'personal') return <Notice onClose={onClose}>Only its owner can change a personal space.</Notice>;
    return (
      <Notice onClose={onClose}>
        Changing a space needs the &quot;Create Spaces&quot; role. An admin can give it to you under App roles.
      </Notice>
    );
  }
  // Keyed by the space: another space's settings start from that space's values.
  return <SettingsForm key={space.id} space={space} onClose={onClose} onRemoved={onRemoved} />;
}

function Notice({ children, onClose }: { children: ReactNode; onClose(): void }) {
  return (
    <div className="py-16 text-center">
      <p className="text-ui text-ink-muted">{children}</p>
      <Button variant="outline" className="mt-4" onClick={onClose}>
        Back
      </Button>
    </div>
  );
}

const APPS: { value: SpaceApp; label: string }[] = [
  { value: 'knowledge', label: 'Knowledge' },
  { value: 'skills', label: 'Skills & Tools' },
];

const SECTION = 'mt-9 border-t border-line pt-8 text-title font-semibold text-ink';
const HINT = 'mb-4 mt-1 text-detail text-ink-muted';
const TOKEN_PLACEHOLDER = 'Paste a token that may read and write the repository';
/** What the token field shows when a token is stored: the token itself never comes back. */
const STORED_TOKEN = '••••••••••••••••';

/** Where the content is kept, as the two cards say it. */
type Kept = 'hexis' | 'mirror';

function SettingsForm({
  space,
  onClose,
  onRemoved,
}: {
  space: ReachableSpace;
  onClose(): void;
  onRemoved(): void;
}) {
  const { put, refresh } = useSpaces();
  const { kbDirName } = useWorkspace();
  const confirm = useConfirm();
  const here = useSpaceLocation();
  const location = useLocation();
  const navigate = useNavigate();
  const mirror = space.mirror;
  const inDatabase = space.source === 'database';
  const [name, setName] = useState(space.name);
  const [description, setDescription] = useState(space.description);
  const [app, setApp] = useState<SpaceApp>(space.app);
  const [kept, setKept] = useState<Kept>(mirror ? 'mirror' : 'hexis');
  const [sync, setSync] = useState<MirrorSync>(
    mirror ? { syncDirection: mirror.syncDirection, crMirror: mirror.crMirror } : DEFAULT_MIRROR_SYNC,
  );
  // The repository a space kept by Hexis is being connected to.
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<'save' | 'sync' | 'remove' | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [sharing, setSharing] = useState<FileTreeEntry | null>(null);
  const nameId = useId();
  const descriptionId = useId();
  const appId = useId();
  const urlId = useId();
  const tokenId = useId();
  const branchId = useId();
  const folderId = useId();

  const edited = () => setSaved(false);
  /** The space mirrors a repository now and stays a mirror. */
  const staysMirror = mirror !== null && kept === 'mirror';
  /** The space is kept by Hexis now and is being connected to a repository. */
  const connecting = mirror === null && kept === 'mirror';
  const refused = mirror !== null && tokenWasRefused(mirror);

  // Only what changed is sent: the server reads a missing field as "leave it".
  const changes: UpdateSpaceRequest = {};
  if (name.trim() !== space.name) changes.name = name.trim();
  if (description.trim() !== space.description) changes.description = description.trim();
  if (app !== space.app) changes.app = app;
  if (mirror && kept === 'hexis') {
    changes.source = { kind: 'hexis' };
  } else if (mirror) {
    if (sync.syncDirection !== mirror.syncDirection) changes.syncDirection = sync.syncDirection;
    if (sync.crMirror !== mirror.crMirror) changes.crMirror = sync.crMirror;
    if (token !== '') changes.token = token;
  } else if (connecting) {
    changes.source = {
      kind: 'mirror',
      url: url.trim(),
      ...(token ? { token } : {}),
      ...(branch.trim() ? { branch: branch.trim() } : {}),
      syncDirection: sync.syncDirection,
      crMirror: sync.crMirror,
    };
  }
  const dirty = Object.keys(changes).length > 0;
  const canSave = dirty && name.trim() !== '' && (!connecting || url.trim() !== '') && busy === null;

  const said = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

  /** Start the fields from what the server answered: the space may be kept somewhere else now. */
  function startFrom(next: SpaceSummary) {
    setName(next.name);
    setDescription(next.description);
    setApp(next.app);
    setKept(next.mirror ? 'mirror' : 'hexis');
    setSync(next.mirror ? { syncDirection: next.mirror.syncDirection, crMirror: next.mirror.crMirror } : DEFAULT_MIRROR_SYNC);
    setUrl('');
    setBranch('');
    setToken('');
  }

  async function save() {
    if (!canSave) return;
    setBusy('save');
    setRefusal(null);
    setSaved(false);
    try {
      let next = await updateSpace(space.id, changes);
      put(next);
      // The address behind these settings names the space by its name and its
      // app. When either changed, the address follows, so closing the settings
      // returns to the same page and not to a space that is no longer there.
      if (here?.space.id === next.id && isReachable(next) && (next.name !== space.name || next.app !== space.app)) {
        navigate(`${addressInSpace(next, here.inside)}${location.search}${location.hash}`, { replace: true });
      }
      startFrom(next);
      setSaved(true);
      // A new token for a mirror that could not sync: try it now, so the page says whether it worked.
      if (changes.token !== undefined && mirror?.lastSyncError && next.mirror) {
        next = await syncSpace(space.id);
        put(next);
      }
    } catch (err) {
      setRefusal(said(err, 'The settings could not be saved. Try again.'));
      // What was saved before a refused sync is on the server: read the space again.
      void refresh();
    } finally {
      setBusy(null);
    }
  }

  async function syncNow() {
    setBusy('sync');
    setRefusal(null);
    try {
      put(await syncSpace(space.id));
    } catch (err) {
      setRefusal(said(err, 'The sync could not be started. Try again.'));
      // The server may have recorded why: read the space again.
      void refresh();
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const answer = await confirm(
      mirror
        ? {
            title: 'Disconnect space',
            message: `Disconnect the space "${space.name}"? The space leaves Hexis. The repository and everything in it stay as they are.`,
            confirmLabel: 'Disconnect',
            destructive: true,
          }
        : {
            title: 'Delete space',
            message: `Delete the space "${spaceLabel(space)}"? The space and its content are deleted after 30 days in the bin.`,
            confirmLabel: 'Delete',
            destructive: true,
          },
    );
    if (!answer.confirmed) return;
    setBusy('remove');
    setRefusal(null);
    try {
      await removeSpace(space.id);
      await refresh();
      onRemoved();
    } catch (err) {
      setRefusal(said(err, 'The space could not be removed. Try again.'));
      setBusy(null);
    }
  }

  const tokenField = (
    <SpaceFieldRow
      label="Access token"
      htmlFor={tokenId}
      bad={staysMirror && refused}
      help={
        staysMirror && refused
          ? 'The repository refused this token. Paste a new one.'
          : 'Stored encrypted. Never shown again, only replaced.'
      }
    >
      <TextField
        id={tokenId}
        type="password"
        autoComplete="off"
        aria-invalid={staysMirror && refused ? true : undefined}
        className={cn(SPACE_INPUT, 'font-mono', staysMirror && refused && 'border-danger ring-1 ring-danger')}
        placeholder={staysMirror && mirror?.hasToken ? STORED_TOKEN : TOKEN_PLACEHOLDER}
        value={token}
        disabled={busy !== null}
        onChange={(e) => {
          setToken(e.target.value);
          edited();
        }}
      />
    </SpaceFieldRow>
  );

  return (
    <div className="pb-14">
      <div className="flex items-center gap-3.5 pb-5 pt-4">
        <SpaceMark name={spaceLabel(space)} size="lg" />
        <div className="min-w-0">
          <div className="text-label uppercase text-ink-faint">Space settings</div>
          <h1 className="truncate text-xl font-semibold text-ink">{spaceLabel(space)}</h1>
        </div>
        <span className="flex-1" />
        <span data-testid="space-source-pill" className="flex flex-none">
          <SpaceSourcePill space={space} />
        </span>
        <Button
          variant="outline"
          size="sm"
          leadingIcon={<Users size={14} />}
          disabled={!kbDirName}
          onClick={() =>
            kbDirName &&
            setSharing({ name: spaceLabel(space), relativePath: spaceRootPath(space, kbDirName), type: 'directory' })
          }
        >
          Share
        </Button>
      </div>

      <h2 className="border-t border-line pt-6 text-title font-semibold text-ink">About</h2>
      <p className={HINT}>
        A space is a record in the platform&apos;s database. Its {inDatabase ? 'name' : 'name and app'} can change without touching any file.
      </p>
      <SpaceFieldRow label="Name" htmlFor={nameId}>
        <TextField
          id={nameId}
          className={SPACE_INPUT}
          value={name}
          disabled={busy !== null}
          onChange={(e) => {
            setName(e.target.value);
            edited();
          }}
        />
      </SpaceFieldRow>
      {space.kind === 'personal' && spaceLabel(space) !== space.name && (
        <p className={HINT}>
          This is the name in the space&apos;s addresses. The app shows it as &quot;{spaceLabel(space)}&quot; until you give it a name of your own.
        </p>
      )}
      <SpaceFieldRow label="Description" htmlFor={descriptionId}>
        <TextField
          id={descriptionId}
          className={SPACE_INPUT}
          value={description}
          disabled={busy !== null}
          onChange={(e) => {
            setDescription(e.target.value);
            edited();
          }}
        />
      </SpaceFieldRow>
      {/* A person has one personal space per app, so it stays in its own; and it has no repository to choose. */}
      {!inDatabase && (
      <SpaceFieldRow label="App" htmlFor={appId}>
        <select
          id={appId}
          className={SPACE_SELECT}
          value={app}
          disabled={busy !== null}
          onChange={(e) => {
            setApp(e.target.value as SpaceApp);
            edited();
          }}
        >
          {APPS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </SpaceFieldRow>
      )}

      {inDatabase ? (
        <>
          <h2 className={SECTION}>Deleted files</h2>
          <p className={HINT}>
            This space is kept in the platform&apos;s database. It has no drafts and no change requests: a change applies at once,
            and the earlier version is kept.
          </p>
          <DeletedFiles spaceId={space.id} />
        </>
      ) : (
        <>
      <h2 className={SECTION}>Where the content is kept</h2>
      <p className={HINT}>Readers and agents see no difference between the two. You can change this later.</p>
      <div role="radiogroup" aria-label="Where the content is kept" className="mb-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <ChoiceCard
          icon={<Box size={16} />}
          title="Kept by Hexis"
          text="Nothing to set up. History, drafts and backups are the platform's job."
          selected={kept === 'hexis'}
          disabled={busy !== null}
          onClick={() => {
            setKept('hexis');
            edited();
          }}
        />
        <ChoiceCard
          icon={<GitBranch size={16} />}
          title="Mirror a git repository"
          text="The space shows a repository, or one folder of it, and stays synced with it."
          selected={kept === 'mirror'}
          disabled={busy !== null}
          onClick={() => {
            setKept('mirror');
            edited();
          }}
        />
      </div>
        </>
      )}

      {staysMirror && mirror && (
        <>
          {/* Which repository, branch and folder a mirror shows is fixed once it is connected: shown, not edited. */}
          <SpaceFieldRow label="Repository URL" htmlFor={urlId}>
            <TextField id={urlId} className={cn(SPACE_INPUT, 'font-mono')} value={mirror.url} readOnly />
          </SpaceFieldRow>
          {mirror.usesConnection ? (
            // Picked from the connected organisation: there is no token of its own to replace.
            <SpaceFieldRow label="Access token">
              <span className="text-ui text-ink-muted">Uses the GitHub connection. This space has no token of its own.</span>
            </SpaceFieldRow>
          ) : (
            tokenField
          )}
          <SpaceFieldRow label="Branch" htmlFor={branchId}>
            <TextField id={branchId} className={cn(SPACE_INPUT, 'font-mono')} value={mirror.branch} readOnly />
          </SpaceFieldRow>
          <SpaceFieldRow
            label={
              <>
                Folder
                <Optional />
              </>
            }
            htmlFor={folderId}
            help="Only this folder of the repository becomes the space."
          >
            <TextField
              id={folderId}
              className={cn(SPACE_INPUT, 'font-mono')}
              value={space.folder}
              placeholder="The whole repository"
              readOnly
            />
          </SpaceFieldRow>
          <MirrorSyncFields
            value={sync}
            disabled={busy !== null}
            onChange={(next) => {
              setSync(next);
              edited();
            }}
          />
          {/* A refused token is said once, on the token field. Every other state of the sync is said here. */}
          {!refused && (
            <SpaceLine data-testid="space-sync-line" className="mt-5">
              {!mirror.lastSyncError && mirror.lastSyncAt && (
                <Badge tone="ok" size="xs" className="flex-none gap-1 uppercase">
                  <Check size={10} aria-hidden="true" />
                  In sync
                </Badge>
              )}
              <span className={cn('min-w-0 flex-1', mirror.lastSyncError && 'text-danger')}>
                {mirror.lastSyncError ? (
                  mirror.lastSyncError
                ) : mirror.lastSyncAt ? (
                  <>
                    {`Synced ${formatRelativeTime(mirror.lastSyncAt)}`}
                    {mirror.lastSyncCommit && (
                      <>
                        {' · commit '}
                        <code className="font-mono">{mirror.lastSyncCommit.slice(0, 7)}</code>
                      </>
                    )}
                  </>
                ) : (
                  'Not synced yet'
                )}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="bg-surface"
                leadingIcon={<RefreshCw size={13} />}
                disabled={busy !== null}
                onClick={() => void syncNow()}
              >
                {busy === 'sync' ? 'Syncing…' : 'Sync now'}
              </Button>
            </SpaceLine>
          )}
        </>
      )}

      {connecting && (
        <>
          <SpaceFieldRow label="Repository URL" htmlFor={urlId}>
            <TextField
              id={urlId}
              className={cn(SPACE_INPUT, 'font-mono')}
              placeholder="https://github.com/your-org/your-repo.git"
              value={url}
              disabled={busy !== null}
              onChange={(e) => {
                setUrl(e.target.value);
                edited();
              }}
            />
          </SpaceFieldRow>
          {tokenField}
          <SpaceFieldRow label="Branch" htmlFor={branchId}>
            <TextField
              id={branchId}
              className={cn(SPACE_INPUT, 'font-mono')}
              placeholder="main"
              value={branch}
              disabled={busy !== null}
              onChange={(e) => {
                setBranch(e.target.value);
                edited();
              }}
            />
          </SpaceFieldRow>
          <MirrorSyncFields
            value={sync}
            disabled={busy !== null}
            onChange={(next) => {
              setSync(next);
              edited();
            }}
          />
        </>
      )}

      <h2 className={SECTION}>Remove</h2>
      <div className="mt-3.5 flex items-center gap-3.5 rounded-lg border border-line px-3.5 py-3">
        <p className="min-w-0 flex-1 text-detail text-ink-muted">
          <span className="block text-ui font-semibold text-ink">
            {mirror ? 'Disconnect this space' : 'Delete this space'}
          </span>
          {mirror
            ? 'The space leaves Hexis. The repository and everything in it stay as they are.'
            : 'The space and its content are deleted after 30 days in the bin.'}
        </p>
        <Button variant="danger" size="sm" disabled={busy !== null} onClick={() => void remove()}>
          {mirror ? 'Disconnect' : 'Delete'}
        </Button>
      </div>

      {refusal && (
        <Banner role="alert" tone="danger" className="mt-6">
          {refusal}
        </Banner>
      )}
      {saved && !dirty && (
        <Banner role="status" tone="ok" className="mt-6">
          Saved.
        </Banner>
      )}

      <div className="mt-9 flex justify-end gap-2 border-t border-line pt-5">
        <Button variant="outline" size="sm" onClick={onClose} disabled={busy === 'save'}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" onClick={() => void save()} disabled={!canSave}>
          {busy === 'save' ? 'Saving…' : 'Save'}
        </Button>
      </div>

      {sharing && (
        <ManageAccessDialog
          key={sharing.relativePath}
          // The rules are edited where the space is read: on its own branch.
          workspaceId={encodeURIComponent(space.defaultBranch)}
          entry={sharing}
          onManageAncestor={setSharing}
          onClose={() => {
            setSharing(null);
            // A grant can change who sees the space.
            void refresh();
          }}
        />
      )}
    </div>
  );
}
