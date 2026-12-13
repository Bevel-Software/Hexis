import { useId, useState, type ReactNode } from 'react';
import { RefreshCw, Users } from 'lucide-react';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { Badge, Banner, Button, TextField, useConfirm } from '../../../shared/components';
import { formatRelativeTime } from '../../../lib/utils';
import { useWorkspace } from '../../workspace';
import { ManageAccessDialog } from '../../access/components/ManageAccessDialog';
import { removeSpace, syncSpace, updateSpace, type UpdateSpaceRequest } from '../services/spaces.api';
import { useSpaces } from '../state/spaces-context';
import { spaceRootPath, type ReachableSpace } from '../utils/space-location';
import { MirrorSyncFields, SpaceFieldRow } from './MirrorSyncFields';
import type { MirrorSync } from '../utils/mirror-sync';
import { SpaceMark } from './SpaceList';

export interface SpaceSettingsPageProps {
  spaceId: string;
  /** Leave the settings: back to the page behind them. */
  onClose(): void;
  /** The space was removed. The host goes somewhere that still exists. */
  onRemoved(): void;
}

/**
 * A space's settings: its name, where its content is kept, how a mirror
 * syncs, who may open it (the Share button opens the access dialog on the
 * space's root folder), and removing it.
 *
 * Only for a person who may manage spaces. Anyone else who follows a link
 * here reads why not.
 */
export function SpaceSettingsPage({ spaceId, onClose, onRemoved }: SpaceSettingsPageProps) {
  const { spaces, mayManage, loading } = useSpaces();
  const space = spaces.find((s) => s.id === spaceId) ?? null;
  if (loading) return <p className="py-16 text-center text-ui text-ink-faint">Loading the space…</p>;
  if (!space) return <Notice onClose={onClose}>There is no such space, or you may not open it.</Notice>;
  if (!mayManage) {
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

const SECTION = 'mt-9 border-t border-line pt-8 text-title font-semibold text-ink';
const HINT = 'mb-4 mt-1 text-detail text-ink-muted';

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
  const mirror = space.mirror;
  const [name, setName] = useState(space.name);
  const [sync, setSync] = useState<MirrorSync>({
    syncDirection: mirror?.syncDirection ?? 'hexis',
    crMirror: mirror?.crMirror ?? null,
  });
  const [replacingToken, setReplacingToken] = useState(false);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<'save' | 'sync' | 'remove' | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [sharing, setSharing] = useState<FileTreeEntry | null>(null);
  const nameId = useId();
  const tokenId = useId();

  // Only what changed is sent: the server reads a missing field as "leave it".
  const changes: UpdateSpaceRequest = {};
  if (name.trim() !== space.name) changes.name = name.trim();
  if (mirror) {
    if (sync.syncDirection !== mirror.syncDirection) changes.syncDirection = sync.syncDirection;
    if (sync.crMirror !== mirror.crMirror) changes.crMirror = sync.crMirror;
    if (replacingToken && token !== '') changes.token = token;
  }
  const dirty = Object.keys(changes).length > 0;
  const canSave = dirty && name.trim() !== '' && busy === null;

  const said = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

  async function save() {
    if (!canSave) return;
    setBusy('save');
    setRefusal(null);
    setSaved(false);
    try {
      put(await updateSpace(space.id, changes));
      setReplacingToken(false);
      setToken('');
      setSaved(true);
    } catch (err) {
      setRefusal(said(err, 'The settings could not be saved. Try again.'));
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
    const answer = await confirm({
      title: 'Remove space',
      message: `Remove the space "${space.name}"? It leaves Hexis. Its files stay where they are kept.`,
      confirmLabel: 'Remove space',
      destructive: true,
    });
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

  const kept =
    space.source === 'mirror'
      ? 'A git repository, mirrored.'
      : space.source === 'hexis'
        ? 'Kept by Hexis.'
        : `Kept with the content this deployment was set up with${space.folder ? `, in the folder ${space.folder}` : ''}.`;

  return (
    <div className="pb-14">
      <div className="flex items-center gap-3.5 pb-5 pt-4">
        <SpaceMark name={space.name} size="lg" />
        <div className="min-w-0">
          <div className="text-label uppercase text-ink-faint">Space settings</div>
          <h1 className="truncate text-xl font-semibold text-ink">{space.name}</h1>
        </div>
        <span className="flex-1" />
        {mirror?.lastSyncError && <Badge tone="danger">Sync failed</Badge>}
        <Button
          variant="outline"
          leadingIcon={<Users size={14} />}
          disabled={!kbDirName}
          onClick={() =>
            kbDirName &&
            setSharing({ name: space.name, relativePath: spaceRootPath(space, kbDirName), type: 'directory' })
          }
        >
          Share
        </Button>
      </div>

      <h2 className="border-t border-line pt-6 text-title font-semibold text-ink">About</h2>
      <p className={HINT}>The name can change without touching any file.</p>
      <SpaceFieldRow label="Name" htmlFor={nameId}>
        <TextField
          id={nameId}
          className="w-full"
          value={name}
          disabled={busy !== null}
          onChange={(e) => {
            setName(e.target.value);
            setSaved(false);
          }}
        />
      </SpaceFieldRow>

      <h2 className={SECTION}>Where the content is kept</h2>
      <p className={HINT}>{kept} This cannot be changed after the space is made.</p>

      {mirror && (
        <>
          <SpaceFieldRow label="Repository address">
            <ReadOnly>{mirror.url}</ReadOnly>
          </SpaceFieldRow>
          <SpaceFieldRow label="Branch">
            <ReadOnly>{mirror.branch}</ReadOnly>
          </SpaceFieldRow>
          <SpaceFieldRow label="Folder">
            <ReadOnly>{space.folder || 'The whole repository'}</ReadOnly>
          </SpaceFieldRow>
          <SpaceFieldRow
            label="Access token"
            htmlFor={replacingToken ? tokenId : undefined}
            help="Stored encrypted. Never shown again, only replaced."
          >
            {replacingToken ? (
              <div className="flex items-center gap-2">
                <TextField
                  id={tokenId}
                  type="password"
                  autoComplete="off"
                  autoFocus
                  className="min-w-0 flex-1 font-mono"
                  placeholder="A token that may read and write the repository"
                  value={token}
                  disabled={busy !== null}
                  onChange={(e) => {
                    setToken(e.target.value);
                    setSaved(false);
                  }}
                />
                <Button
                  variant="quiet"
                  size="sm"
                  onClick={() => {
                    setReplacingToken(false);
                    setToken('');
                  }}
                >
                  Keep the stored token
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <span className="text-ui text-ink-muted">{mirror.hasToken ? 'A token is stored.' : 'No token is stored.'}</span>
                <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => setReplacingToken(true)}>
                  Replace token
                </Button>
              </div>
            )}
          </SpaceFieldRow>
          <MirrorSyncFields
            value={sync}
            disabled={busy !== null}
            onChange={(next) => {
              setSync(next);
              setSaved(false);
            }}
          />
          <div
            data-testid="space-sync-line"
            className="mt-5 flex flex-wrap items-center gap-2.5 rounded-md border border-line bg-sunken px-3 py-2 text-detail text-ink-muted"
          >
            {mirror.lastSyncError ? (
              <Badge tone="danger">Sync failed</Badge>
            ) : mirror.lastSyncAt ? (
              <Badge tone="ok">In sync</Badge>
            ) : null}
            <span className="min-w-0 flex-1">
              {mirror.lastSyncError
                ? `${mirror.lastSyncError}${mirror.lastSyncAt ? ` Last synced ${formatRelativeTime(mirror.lastSyncAt)}.` : ''}`
                : mirror.lastSyncAt
                  ? `Last synced ${formatRelativeTime(mirror.lastSyncAt)}.`
                  : 'Not synced yet.'}
            </span>
            <Button
              variant="outline"
              size="sm"
              leadingIcon={<RefreshCw size={13} />}
              disabled={busy !== null}
              onClick={() => void syncNow()}
            >
              {busy === 'sync' ? 'Syncing…' : 'Sync now'}
            </Button>
          </div>
        </>
      )}

      {space.source !== 'first' && (
        <>
          <h2 className={SECTION}>Remove</h2>
          <div className="mt-3.5 flex items-center gap-3.5 rounded-lg border border-line px-3.5 py-3">
            <p className="min-w-0 flex-1 text-detail text-ink-muted">
              <span className="block text-ui font-semibold text-ink">Remove this space</span>
              The space leaves Hexis. Its files stay where they are kept.
            </p>
            <Button variant="danger" disabled={busy !== null} onClick={() => void remove()}>
              {busy === 'remove' ? 'Removing…' : 'Remove space'}
            </Button>
          </div>
        </>
      )}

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
        <Button variant="quiet" onClick={onClose} disabled={busy === 'save'}>
          {dirty ? 'Cancel' : 'Close'}
        </Button>
        <Button variant="primary" onClick={() => void save()} disabled={!canSave}>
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

function ReadOnly({ children }: { children: ReactNode }) {
  return <span className="block truncate font-mono text-detail text-ink">{children}</span>;
}
