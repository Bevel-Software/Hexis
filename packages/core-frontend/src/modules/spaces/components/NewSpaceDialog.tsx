import { useContext, useEffect, useId, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { Box, Check, ChevronRight, Folder, GitBranch } from 'lucide-react';
import { AdminContext } from '../../admin';
import { Badge, Banner, Button, Dialog, TextField } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import {
  createSpace,
  listConnectedRepositories,
  readRepositoryContents,
  type ConnectedRepositories,
  type CreateSpaceRequest,
  type RepositoryContents,
  type SpaceApp,
  type SpaceSummary,
  type SpaceSyncDirection,
} from '../services/spaces.api';
import { useSpaces } from '../state/spaces-context';
import { Optional, SPACE_INPUT, SPACE_SELECT, SpaceFieldRow, SyncDirectionField } from './MirrorSyncFields';
import { DEFAULT_MIRROR_SYNC, lastSegment, repositoryLabel } from '../utils/mirror-sync';
import { ChoiceCard, SpaceLine } from './space-parts';

const APP_NAMES: Record<SpaceApp, string> = { knowledge: 'Knowledge', skills: 'Skills & Tools' };

/**
 * The steps of the dialog. `kind`: where the content lives. `name`: a space
 * kept by Hexis needs only a name. `repository`: which repository a mirror
 * shows, picked from the connected organisation or pasted. `what`: which
 * folder of it becomes the space, and how it syncs.
 */
type Step = 'kind' | 'name' | 'repository' | 'what';

const HINT = 'mb-3 text-detail text-ink-muted';
const LINK = 'text-left text-detail text-accent hover:underline disabled:cursor-not-allowed disabled:opacity-50';

export interface NewSpaceDialogProps {
  /** The app the space is added to. */
  app: SpaceApp;
  onClose(): void;
  /** The space was made. The host goes to it. */
  onCreated(space: SpaceSummary): void;
}

/**
 * Make a space, in a few short steps. First where its content lives. A
 * space kept by Hexis then needs only a name. A mirror picks a repository of
 * the connected GitHub organisation, or takes a pasted address and a token,
 * and then says which folder of it becomes the space.
 *
 * The server checks everything (the name, the address, the token) and its
 * refusal is shown as it wrote it.
 */
export function NewSpaceDialog({ app, onClose, onCreated }: NewSpaceDialogProps) {
  const { refresh, put } = useSpaces();
  const admin = useContext(AdminContext);
  const [step, setStep] = useState<Step>('kind');
  const [mirror, setMirror] = useState(false);
  // Null until the server has said which repositories the connected organisation has.
  const [connected, setConnected] = useState<ConnectedRepositories | null>(null);
  // The person chose to paste an address though an organisation is connected.
  const [pasting, setPasting] = useState(false);
  const [url, setUrl] = useState('');
  // Whether the repository was picked from the organisation: it then needs no token.
  const [picked, setPicked] = useState(false);
  // The picked repository as `owner/name`, and the branch chosen for it. Null: its default branch.
  const [pickedName, setPickedName] = useState('');
  const [pickedBranch, setPickedBranch] = useState<string | null>(null);
  const [contents, setContents] = useState<{ key: string; repository: string; value: RepositoryContents | null } | null>(
    null,
  );
  const [token, setToken] = useState('');
  const [branch, setBranch] = useState('');
  const [folder, setFolder] = useState('');
  const [direction, setDirection] = useState<SpaceSyncDirection>(DEFAULT_MIRROR_SYNC.syncDirection);
  // Null until the person types a name: a mirror is then named after its folder or its repository.
  const [typedName, setTypedName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const nameId = useId();
  const urlId = useId();
  const tokenId = useId();
  const branchId = useId();
  const folderId = useId();

  useEffect(() => {
    let gone = false;
    void listConnectedRepositories().then((answer) => {
      if (!gone) setConnected(answer);
    });
    return () => {
      gone = true;
    };
  }, []);

  // What the picked repository holds, tagged with the question it answers
  // (`contentsKey`). `value: null`: the server could not say, and the folder
  // and the branch are asked for in text fields.
  const contentsKey = picked && step === 'what' ? `${pickedName}\n${pickedBranch ?? ''}` : null;
  useEffect(() => {
    if (contentsKey === null) return;
    let gone = false;
    void readRepositoryContents(pickedName, pickedBranch ?? undefined).then((value) => {
      if (gone) return;
      setContents({ key: contentsKey, repository: pickedName, value });
      if (value === null) {
        // The text field takes over with the branch the person had chosen.
        if (pickedBranch) setBranch(pickedBranch);
        return;
      }
      // A folder the other branch does not have cannot stay chosen.
      setFolder((chosen) => (value.folders.some((f) => f.folder === chosen) ? chosen : ''));
    });
    return () => {
      gone = true;
    };
  }, [contentsKey, pickedName, pickedBranch]);
  // The last answer for this repository. Kept on screen while another branch is read.
  const answered = picked && contents?.repository === pickedName ? contents : null;
  const reading = contentsKey !== null && contents?.key !== contentsKey;
  const picker = answered?.value ?? null;
  // The branch the space will mirror: the one chosen, or the one the server read (the default).
  const mirroredBranch = picker ? (pickedBranch ?? picker.branch) : branch.trim();

  const name = typedName ?? (mirror ? lastSegment(folder.trim() || url) : '');
  const manual = connected !== null && (!connected.connected || pasting);
  const organisation = connected?.repositories[0]?.fullName.split('/')[0] ?? '';
  const canCreate = !busy && name.trim() !== '' && (!mirror || url.trim() !== '');

  const go = (next: Step) => {
    setRefusal(null);
    setStep(next);
  };
  const back = () => go(step === 'what' ? 'repository' : 'kind');

  async function create() {
    if (!canCreate) return;
    const request: CreateSpaceRequest = { app, name: name.trim() };
    if (mirror) {
      request.mirror = {
        url: url.trim(),
        // Left out when empty: a repository of the connected organisation needs no token of its own.
        ...(!picked && token ? { token } : {}),
        ...(mirroredBranch ? { branch: mirroredBranch } : {}),
        ...(folder.trim() ? { folder: folder.trim() } : {}),
        syncDirection: direction,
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

  const stepNumber = step === 'kind' ? 1 : step === 'what' ? 3 : 2;
  const createOnEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter') void create();
  };

  let body;
  let action = null;
  if (step === 'kind') {
    body = (
      <>
        <p className={HINT}>
          This space is added to <span className="font-semibold text-ink">{APP_NAMES[app]}</span>. Where should its
          content live? You can change it later.
        </p>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <ChoiceCard
            icon={<Box size={16} />}
            title="Start an empty space"
            text="Kept by Hexis. Nothing to set up: history, drafts and backups are the platform's job."
            onClick={() => {
              setMirror(false);
              go('name');
            }}
          />
          <ChoiceCard
            icon={<GitBranch size={16} />}
            title="Connect a git repository"
            text="The space shows a repository, or one folder of it, and stays synced with it."
            onClick={() => {
              setMirror(true);
              go('repository');
            }}
          />
        </div>
      </>
    );
  } else if (step === 'name') {
    body = (
      <>
        <SpaceFieldRow label="Name" htmlFor={nameId}>
          <TextField
            id={nameId}
            className={SPACE_INPUT}
            autoFocus
            placeholder="For example: Customer Success"
            value={name}
            disabled={busy}
            onChange={(e) => setTypedName(e.target.value)}
            onKeyDown={createOnEnter}
          />
        </SpaceFieldRow>
        <p className={HINT}>You can connect a repository to this space later, in its settings.</p>
      </>
    );
    action = (
      <Button variant="primary" size="sm" onClick={() => void create()} disabled={!canCreate}>
        {busy ? 'Creating…' : 'Create space'}
      </Button>
    );
  } else if (step === 'repository' && connected === null) {
    body = <p className={HINT}>Looking for connected repositories…</p>;
  } else if (step === 'repository' && !manual) {
    body = (
      <>
        <SpaceLine className="mb-3">
          <Badge tone="ok" size="xs" className="flex-none gap-1 uppercase">
            <Check size={10} aria-hidden="true" />
            Connected
          </Badge>
          <span className="min-w-0 flex-1">
            GitHub organisation{organisation && <span className="font-semibold text-ink"> {organisation}</span>}
          </span>
        </SpaceLine>
        <p className={HINT}>Pick the repository to show as a space.</p>
        <div
          aria-label="Repositories"
          role="group"
          className="mb-3 flex max-h-[230px] flex-col gap-px overflow-auto rounded-md border border-line p-1"
        >
          {connected?.repositories.length === 0 && (
            <p className="px-2.5 py-1.5 text-ui text-ink-faint">The GitHub connection reaches no repository yet.</p>
          )}
          {connected?.repositories.map((repository) => (
            <button
              key={repository.url}
              type="button"
              className="flex w-full items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-left text-ui text-ink-muted transition-colors hover:bg-hover hover:text-ink"
              onClick={() => {
                setUrl(repository.url);
                setPicked(true);
                setPickedName(repository.fullName);
                setPickedBranch(null);
                setBranch('');
                setFolder('');
                go('what');
              }}
            >
              <GitBranch size={14} className="flex-none text-ink-faint" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{repository.fullName}</span>
              {repository.spaces > 0 && (
                <span className="flex-none whitespace-nowrap text-meta text-ink-faint">
                  {`${repository.spaces} space${repository.spaces > 1 ? 's' : ''} already`}
                </span>
              )}
              <ChevronRight size={14} className="flex-none text-ink-faint" aria-hidden="true" />
            </button>
          ))}
        </div>
        {/* To the Deployment page, not to GitHub: what is changed there is listed here only once that page has read it again. */}
        {!admin?.isAdminLoading && (
          <p className="mb-2 text-detail text-ink-muted">
            Is one missing?{' '}
            {admin?.isAdmin ? (
              <Link to="/deployment#github" className="text-accent hover:underline" onClick={onClose}>
                Change which repositories are connected
              </Link>
            ) : (
              'An admin can connect more repositories on the Deployment page.'
            )}
          </p>
        )}
        <button type="button" className={LINK} onClick={() => setPasting(true)}>
          The repository is somewhere else: paste its URL and a token
        </button>
      </>
    );
  } else if (step === 'repository') {
    body = (
      <>
        <SpaceFieldRow label="Repository URL" htmlFor={urlId}>
          <TextField
            id={urlId}
            className={cn(SPACE_INPUT, 'font-mono')}
            autoFocus
            placeholder="https://gitlab.example.com/your-org/your-repo.git"
            value={picked ? '' : url}
            onChange={(e) => {
              setUrl(e.target.value);
              setPicked(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !picked && url.trim() !== '') go('what');
            }}
          />
        </SpaceFieldRow>
        <SpaceFieldRow label="Access token" htmlFor={tokenId} help="Stored encrypted. Never shown again, only replaced.">
          <TextField
            id={tokenId}
            type="password"
            autoComplete="off"
            className={cn(SPACE_INPUT, 'font-mono')}
            placeholder="Paste a token that may read and write the repository"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </SpaceFieldRow>
        {connected?.connected && (
          <button type="button" className={LINK} onClick={() => setPasting(false)}>
            Pick from the connected GitHub organisation instead
          </button>
        )}
      </>
    );
    action = (
      <Button variant="primary" size="sm" onClick={() => go('what')} disabled={picked || url.trim() === ''}>
        Continue
      </Button>
    );
  } else {
    body = (
      <>
        <SpaceLine className="mb-1">
          <GitBranch size={14} className="flex-none" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-semibold text-ink">{repositoryLabel(url)}</span>
          <Button variant="outline" size="sm" className="bg-surface" onClick={back} disabled={busy}>
            Change
          </Button>
        </SpaceLine>
        <h3 className="mb-1 mt-4 text-body font-semibold leading-normal text-ink">What becomes the space</h3>
        <p className={HINT}>One repository can feed several spaces, one per folder.</p>
        {picker ? (
          <>
            <div
              role="radiogroup"
              aria-label="What becomes the space"
              aria-busy={reading}
              className={cn(
                'mb-3 flex max-h-[230px] flex-col gap-px overflow-auto rounded-md border border-line p-1',
                reading && 'opacity-60',
              )}
            >
              {picker.folders.map((entry) => {
                const on = entry.folder === folder;
                return (
                  <button
                    key={entry.folder}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={busy || reading}
                    className={cn(
                      'flex w-full items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-left text-ui transition-colors',
                      on ? 'bg-hover font-semibold text-ink' : 'text-ink-muted hover:bg-hover hover:text-ink',
                    )}
                    onClick={() => setFolder(entry.folder)}
                  >
                    {entry.folder === '' ? (
                      <GitBranch size={14} className="flex-none text-ink-faint" aria-hidden="true" />
                    ) : (
                      <Folder size={14} className="flex-none text-ink-faint" aria-hidden="true" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{entry.folder || 'The whole repository'}</span>
                    {/* Said, not refused: one folder can feed more than one space. */}
                    {entry.space !== null && (
                      <span className="flex-none whitespace-nowrap text-meta font-normal text-ink-faint">
                        {`Already the space ${entry.space}`}
                      </span>
                    )}
                    {on && <Check size={14} className="flex-none" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            <SpaceFieldRow label="Branch" htmlFor={branchId}>
              <select
                id={branchId}
                className={SPACE_SELECT}
                value={pickedBranch ?? picker.branch}
                disabled={busy || reading}
                onChange={(e) => setPickedBranch(e.target.value)}
              >
                {/* The branch being read is listed before its answer says so. */}
                {[...new Set([...picker.branches, pickedBranch ?? picker.branch])].map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </SpaceFieldRow>
          </>
        ) : reading && answered === null ? (
          <p className={HINT}>Reading the repository…</p>
        ) : (
          <>
            <SpaceFieldRow
              label={
                <>
                  Folder
                  <Optional />
                </>
              }
              htmlFor={folderId}
            >
              <TextField
                id={folderId}
                className={cn(SPACE_INPUT, 'font-mono')}
                autoFocus
                placeholder="Leave empty to mirror the whole repository"
                value={folder}
                disabled={busy}
                onChange={(e) => setFolder(e.target.value)}
              />
            </SpaceFieldRow>
            <SpaceFieldRow label="Branch" htmlFor={branchId}>
              <TextField
                id={branchId}
                className={cn(SPACE_INPUT, 'font-mono')}
                placeholder="main"
                value={branch}
                disabled={busy}
                onChange={(e) => setBranch(e.target.value)}
              />
            </SpaceFieldRow>
          </>
        )}
        <SyncDirectionField value={direction} onChange={setDirection} disabled={busy} />
        <SpaceFieldRow label="Space name" htmlFor={nameId}>
          <TextField
            id={nameId}
            className={SPACE_INPUT}
            value={name}
            disabled={busy}
            onChange={(e) => setTypedName(e.target.value)}
            onKeyDown={createOnEnter}
          />
        </SpaceFieldRow>
      </>
    );
    action = (
      <Button variant="primary" size="sm" onClick={() => void create()} disabled={!canCreate}>
        {busy ? 'Connecting…' : 'Connect and create'}
      </Button>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={
        <>
          New space in Bevel{' '}
          {step !== 'kind' && (
            <span className="ml-1.5 text-meta font-normal text-ink-faint">{`Step ${stepNumber} of ${mirror ? 3 : 2}`}</span>
          )}
        </>
      }
      size="xl"
      busy={busy}
      footer={
        <>
          {step !== 'kind' && (
            <Button variant="outline" size="sm" className="mr-auto" onClick={back} disabled={busy}>
              Back
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {action}
        </>
      }
    >
      {body}
      {refusal && (
        <Banner role="alert" tone="danger" className="mt-2">
          {refusal}
        </Banner>
      )}
    </Dialog>
  );
}
