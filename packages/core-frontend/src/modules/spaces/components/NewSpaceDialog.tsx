import { useId, useState, type ReactNode } from 'react';
import { Box, GitBranch } from 'lucide-react';
import { Banner, Button, Dialog, TextField } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import { createSpace, type CreateSpaceRequest, type SpaceApp, type SpaceSummary } from '../services/spaces.api';
import { useSpaces } from '../state/spaces-context';
import { MirrorSyncFields, SpaceFieldRow } from './MirrorSyncFields';
import { DEFAULT_MIRROR_SYNC, type MirrorSync } from '../utils/mirror-sync';

const APP_NAMES: Record<SpaceApp, string> = { knowledge: 'Knowledge', skills: 'Skills & Tools' };

type Source = 'hexis' | 'mirror';

export interface NewSpaceDialogProps {
  /** The app the space is added to. */
  app: SpaceApp;
  onClose(): void;
  /** The space was made. The host goes to it. */
  onCreated(space: SpaceSummary): void;
}

/**
 * Make a space: kept by Hexis, which needs only a name, or a mirror of a git
 * repository. The server checks everything (the name, the address, the
 * token) and its refusal is shown as it wrote it.
 */
export function NewSpaceDialog({ app, onClose, onCreated }: NewSpaceDialogProps) {
  const { refresh, put } = useSpaces();
  const [name, setName] = useState('');
  const [source, setSource] = useState<Source>('hexis');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [branch, setBranch] = useState('');
  const [folder, setFolder] = useState('');
  const [sync, setSync] = useState<MirrorSync>(DEFAULT_MIRROR_SYNC);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const nameId = useId();
  const urlId = useId();
  const tokenId = useId();
  const branchId = useId();
  const folderId = useId();

  const mirror = source === 'mirror';
  const canCreate = !busy && name.trim() !== '' && (!mirror || url.trim() !== '');

  async function create() {
    if (!canCreate) return;
    const request: CreateSpaceRequest = { app, name: name.trim() };
    if (mirror) {
      request.mirror = {
        url: url.trim(),
        // Left out when empty: a repository this deployment mirrors already needs no second token.
        ...(token ? { token } : {}),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
        ...(folder.trim() ? { folder: folder.trim() } : {}),
        syncDirection: sync.syncDirection,
        crMirror: sync.crMirror,
      };
    }
    setBusy(true);
    setRefusal(null);
    try {
      const space = await createSpace(request);
      put(space);
      void refresh();
      onCreated(space);
      onClose();
    } catch (err) {
      setRefusal(err instanceof Error ? err.message : 'The space could not be made. Try again.');
      setBusy(false);
    }
  }

  const option = (value: Source, icon: ReactNode, title: string, text: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={source === value}
      disabled={busy}
      onClick={() => setSource(value)}
      className={cn(
        'flex items-start gap-2.5 rounded-lg border bg-surface p-3 text-left transition-colors hover:bg-surface-hover',
        source === value ? 'border-accent ring-1 ring-accent' : 'border-line-strong',
      )}
    >
      <span className={cn('mt-0.5 flex-none', source === value ? 'text-accent' : 'text-ink-muted')}>{icon}</span>
      <span className="min-w-0">
        <span className="block text-ui font-semibold text-ink">{title}</span>
        <span className="block text-detail text-ink-muted">{text}</span>
      </span>
    </button>
  );

  return (
    <Dialog
      open
      onClose={onClose}
      title="New space"
      size="xl"
      busy={busy}
      footer={
        <>
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void create()} disabled={!canCreate}>
            {busy ? (mirror ? 'Connecting…' : 'Creating…') : mirror ? 'Connect and create' : 'Create space'}
          </Button>
        </>
      }
    >
      <p className="mb-3.5 text-ui text-ink-muted">
        This space is added to <span className="font-semibold text-ink">{APP_NAMES[app]}</span>.
      </p>

      <SpaceFieldRow label="Name" htmlFor={nameId}>
        <TextField
          id={nameId}
          className="w-full"
          autoFocus
          placeholder="For example: Customer Success"
          value={name}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void create();
          }}
        />
      </SpaceFieldRow>

      <div role="radiogroup" aria-label="Where the content is kept" className="mb-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {option('hexis', <Box size={16} />, 'Kept by Hexis', 'Nothing to set up. History, drafts and backups are kept for you.')}
        {option(
          'mirror',
          <GitBranch size={16} />,
          'Mirror a git repository',
          'The space shows a repository, or one folder of it, and stays synced with it.',
        )}
      </div>

      {mirror && (
        <>
          <SpaceFieldRow label="Repository address" htmlFor={urlId}>
            <TextField
              id={urlId}
              className="w-full font-mono"
              placeholder="https://github.com/your-org/your-repo.git"
              value={url}
              disabled={busy}
              onChange={(e) => setUrl(e.target.value)}
            />
          </SpaceFieldRow>
          <SpaceFieldRow label="Access token" htmlFor={tokenId} help="Stored encrypted. Never shown again, only replaced.">
            <TextField
              id={tokenId}
              type="password"
              autoComplete="off"
              className="w-full font-mono"
              placeholder="A token that may read and write the repository"
              value={token}
              disabled={busy}
              onChange={(e) => setToken(e.target.value)}
            />
          </SpaceFieldRow>
          <SpaceFieldRow label="Branch (optional)" htmlFor={branchId} help="Leave empty to use the repository's own default.">
            <TextField
              id={branchId}
              className="w-full font-mono"
              value={branch}
              disabled={busy}
              onChange={(e) => setBranch(e.target.value)}
            />
          </SpaceFieldRow>
          <SpaceFieldRow
            label="Folder (optional)"
            htmlFor={folderId}
            help="Only this folder of the repository becomes the space. Leave empty to mirror the whole repository."
          >
            <TextField
              id={folderId}
              className="w-full font-mono"
              value={folder}
              disabled={busy}
              onChange={(e) => setFolder(e.target.value)}
            />
          </SpaceFieldRow>
          <MirrorSyncFields value={sync} onChange={setSync} disabled={busy} />
        </>
      )}

      {refusal && (
        <Banner role="alert" tone="danger" className="mt-2">
          {refusal}
        </Banner>
      )}
    </Dialog>
  );
}
