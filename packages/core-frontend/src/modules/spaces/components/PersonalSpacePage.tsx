import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ChevronRight, File, Folder, FolderPlus, History, Pencil, Plus, Trash2 } from 'lucide-react';
import { Banner, Button, Dialog, IconButton, TextField, useConfirm } from '../../../shared/components';
import { Markdown } from '../../../shared/markdown/Markdown';
import { formatRelativeTime } from '../../../lib/utils';
import {
  ensurePersonalSpace,
  listPersonalFiles,
  listPersonalRemoved,
  listPersonalVersions,
  restorePersonalRemoved,
  type PersonalRemoved,
  makePersonalFolder,
  movePersonalEntry,
  readPersonalFile,
  readPersonalVersion,
  removePersonalEntry,
  removeSpace,
  savePersonalFile,
  updateSpace,
  type PersonalEntry,
  type PersonalVersion,
  type SpaceApp,
} from '../services/spaces.api';
import { useSpaces } from '../state/spaces-context';
import { personalSpaceAddress } from '../utils/personal-space-address';
import { SPACE_APP_ROOT } from '../utils/space-address';

/**
 * The files removed from the space that can still be brought back. Closed
 * until asked for: most visits are not about a removed file. A restored
 * file returns where it was, with its versions.
 */
function RemovedFiles({ spaceId, busy, restore }: { spaceId: string; busy: boolean; restore: (id: string) => Promise<void> }) {
  const [removed, setRemoved] = useState<PersonalRemoved[] | null>(null);
  const [failed, setFailed] = useState(false);
  const read = () =>
    listPersonalRemoved(spaceId).then(
      (list) => {
        setFailed(false);
        setRemoved(list);
      },
      () => setFailed(true),
    );
  return (
    <section aria-label="Deleted files" className="flex flex-col gap-2">
      <div>
        <Button size="sm" leadingIcon={<Trash2 size={13} />} onClick={() => void (removed ? Promise.resolve(setRemoved(null)) : read())}>
          Deleted files
        </Button>
      </div>
      {failed && <p className="text-ui text-ink-faint">The deleted files could not be read.</p>}
      {removed && (
        <ul className="flex flex-col gap-0.5 rounded-sm border border-line p-2 text-ui" data-testid="personal-space-removed">
          {removed.length === 0 && <li className="text-ink-faint">Nothing deleted here can be brought back.</li>}
          {removed.map((file) => (
            <li key={file.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-ink-muted">{file.path}</span>
              <span className="text-meta text-ink-faint">deleted {formatRelativeTime(file.removedAt)}</span>
              <Button size="sm" disabled={busy} onClick={() => void restore(file.id).then(read)}>
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A name the page asks for: of a new page or folder, or a new name for something. */
interface NameQuestion {
  title: string;
  initial: string;
  confirmLabel: string;
  /** Called with the name, trimmed and not empty. */
  run: (name: string) => void;
}

/** The question, in the app's own dialog. Enter answers it; an empty name cannot be given. */
function NameDialog({ question, onClose }: { question: NameQuestion; onClose: () => void }) {
  const [name, setName] = useState(question.initial);
  const given = name.trim();
  const answer = () => {
    if (!given) return;
    onClose();
    question.run(given);
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={question.title}
      size="sm"
      footer={
        <span className="flex justify-end gap-2">
          <Button size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" disabled={!given} onClick={answer}>
            {question.confirmLabel}
          </Button>
        </span>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          answer();
        }}
      >
        <TextField aria-label="Name" autoFocus className="w-full" value={name} onChange={(e) => setName(e.target.value)} />
      </form>
    </Dialog>
  );
}

const parentOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const joined = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);

/**
 * A person's own space of one app: its folders and files, kept in the
 * database. Only they can open it. There are no drafts here: a save applies
 * at once, and the text a file held before stays as a version.
 */
export function PersonalSpacePage() {
  const params = useParams();
  const app: SpaceApp = params.app === 'skills' ? 'skills' : 'knowledge';
  const path = (params['*'] ?? '').replace(/\/+$/, '');
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { personal, put, refresh, loading } = useSpaces();
  const space = personal.find((candidate) => candidate.app === app) ?? null;

  const [folder, setFolder] = useState('');
  const [entries, setEntries] = useState<PersonalEntry[]>([]);
  /** The open file's text as saved, or null when a folder is open. */
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const [versions, setVersions] = useState<PersonalVersion[] | null>(null);
  const [shown, setShown] = useState<{ version: number; content: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The name being asked for, in the app's own dialog. */
  const [asking, setAsking] = useState<NameQuestion | null>(null);

  const spaceId = space?.id ?? null;

  /** Read what the address names: a file with its folder, or a folder. */
  const load = useCallback((): Promise<void> => {
    if (!spaceId) return Promise.resolve();
    const read = async () => {
      const file = path === '' ? null : await readPersonalFile(spaceId, path).catch(() => null);
      const at = file ? parentOf(path) : path;
      return { file, at, listed: await listPersonalFiles(spaceId, at) };
    };
    // Everything is set after the answers, together: what was shown stays until then.
    return read().then(
      ({ file, at, listed }) => {
        setError(null);
        setVersions(null);
        setShown(null);
        setEntries(listed);
        setFolder(at);
        setSaved(file ? file.content : null);
        setText(file ? file.content : '');
        setEditing(false);
      },
      (err: unknown) => setError(err instanceof Error ? err.message : 'This could not be read.'),
    );
  }, [spaceId, path]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Run a change, say what the server refused, and read the folder again. */
  const change = async (run: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await run();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  const open = (to: string) => navigate(personalSpaceAddress(app, to));
  const back = SPACE_APP_ROOT[app];

  if (!space) {
    return (
      <div className="mx-auto flex max-w-xl flex-col gap-3 p-8" data-testid="personal-space-none">
        <h1 className="text-title font-semibold text-ink">Your personal space</h1>
        <p className="text-ui text-ink-muted">
          A place for your own {app === 'skills' ? 'skills and tools' : 'notes and pages'}. Only you can open it. Nothing in it is shared until
          you move it into a shared space.
        </p>
        {error && (
          <Banner tone="danger" role="alert">
            {error}
          </Banner>
        )}
        <div className="flex gap-2">
          <Button
            variant="primary"
            disabled={busy || loading}
            onClick={() =>
              void change(async () => {
                put(await ensurePersonalSpace(app));
              })
            }
          >
            Make my personal space
          </Button>
          <Link to={back} className="self-center text-ui text-ink-muted hover:text-ink">
            Back
          </Link>
        </div>
      </div>
    );
  }

  const isFile = saved !== null;
  const crumbs = (isFile ? path : folder).split('/').filter(Boolean);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="personal-space">
      <header className="flex flex-none items-center gap-2 border-b border-line px-4 py-2.5">
        <Link to={back} title="Back" aria-label="Back" className="text-ink-faint hover:text-ink">
          <ArrowLeft size={15} />
        </Link>
        <nav className="flex min-w-0 flex-1 items-center gap-1 text-ui" aria-label="Where you are">
          <button type="button" className="truncate font-semibold text-ink hover:underline" onClick={() => open('')}>
            {space.name}
          </button>
          {crumbs.map((part, i) => (
            <span key={crumbs.slice(0, i + 1).join('/')} className="flex min-w-0 items-center gap-1">
              <ChevronRight size={12} className="flex-none text-ink-faint" />
              <button type="button" className="truncate text-ink-muted hover:text-ink hover:underline" onClick={() => open(crumbs.slice(0, i + 1).join('/'))}>
                {part}
              </button>
            </span>
          ))}
        </nav>
        <span className="flex-none text-meta text-ink-faint">Only you can see this space</span>
        <IconButton
          size={22}
          title="Rename this space"
          aria-label="Rename this space"
          disabled={busy}
          onClick={() =>
            setAsking({
              title: 'Rename your space',
              initial: space.name,
              confirmLabel: 'Rename',
              run: (name) => {
                if (name !== space.name) void change(async () => put(await updateSpace(space.id, { name })));
              },
            })
          }
        >
          <Pencil size={13} />
        </IconButton>
        <IconButton
          size={22}
          title="Remove this space"
          aria-label="Remove this space"
          disabled={busy}
          onClick={() =>
            void confirm({
              title: 'Remove your personal space',
              message: `Remove "${space.name}" and everything in it? It is kept for 30 days, then deleted for good.`,
              confirmLabel: 'Remove',
              destructive: true,
            }).then((answer) => {
              if (!answer.confirmed) return;
              void change(async () => {
                await removeSpace(space.id);
                await refresh();
                navigate(back);
              });
            })
          }
        >
          <Trash2 size={13} />
        </IconButton>
      </header>
      {error && (
        <div className="flex-none px-4 pt-3">
          <Banner tone="danger" role="alert">
            {error}
          </Banner>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-72 flex-none flex-col border-r border-line">
          <div className="flex flex-none items-center gap-1 px-3 py-2">
            <span className="text-label uppercase text-ink-faint">{folder ? nameOf(folder) : 'Files'}</span>
            <span className="ml-auto flex items-center gap-0.5">
              <IconButton
                size={22}
                title="New page"
                aria-label="New page"
                disabled={busy}
                onClick={() =>
                  setAsking({
                    title: 'New page',
                    initial: 'Untitled.md',
                    confirmLabel: 'Create',
                    run: (name) => {
                      const to = joined(folder, name);
                      void change(async () => {
                        await savePersonalFile(space.id, to, '');
                        open(to);
                      });
                    },
                  })
                }
              >
                <Plus size={13} />
              </IconButton>
              <IconButton
                size={22}
                title="New folder"
                aria-label="New folder"
                disabled={busy}
                onClick={() =>
                  setAsking({
                    title: 'New folder',
                    initial: '',
                    confirmLabel: 'Create',
                    run: (name) => void change(() => makePersonalFolder(space.id, joined(folder, name))),
                  })
                }
              >
                <FolderPlus size={13} />
              </IconButton>
            </span>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3" data-testid="personal-space-entries">
            {folder !== '' && (
              <li>
                <button type="button" className="flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left text-ui text-ink-muted hover:bg-hover" onClick={() => open(parentOf(folder))}>
                  <ArrowLeft size={13} /> Up
                </button>
              </li>
            )}
            {entries.length === 0 && <li className="px-2 py-1 text-ui text-ink-faint">Nothing here yet.</li>}
            {entries.map((entry) => (
              <li key={entry.path} className="group flex items-center gap-0.5 rounded-sm hover:bg-hover">
                <button
                  type="button"
                  className={`flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left text-ui ${entry.path === path ? 'font-semibold text-ink' : 'text-ink-muted'}`}
                  onClick={() => open(entry.path)}
                >
                  {entry.type === 'directory' ? <Folder size={13} className="flex-none" /> : <File size={13} className="flex-none" />}
                  <span className="truncate">{entry.name}</span>
                </button>
                <IconButton
                  size={22}
                  className="hidden group-hover:inline-flex group-focus-within:inline-flex"
                  title="Rename"
                  aria-label={`Rename ${entry.name}`}
                  disabled={busy}
                  onClick={() =>
                    setAsking({
                      title: `Rename ${entry.name}`,
                      initial: entry.name,
                      confirmLabel: 'Rename',
                      run: (name) => {
                        if (name === entry.name) return;
                        const to = joined(parentOf(entry.path), name);
                        void change(async () => {
                          await movePersonalEntry(space.id, entry.path, to);
                          if (entry.path === path) open(to);
                        });
                      },
                    })
                  }
                >
                  <Pencil size={12} />
                </IconButton>
                <IconButton
                  size={22}
                  className="hidden group-hover:inline-flex group-focus-within:inline-flex"
                  title="Delete"
                  aria-label={`Delete ${entry.name}`}
                  disabled={busy}
                  onClick={() => {
                    const what = entry.type === 'directory' ? `the folder "${entry.name}" and everything in it` : `"${entry.name}"`;
                    void confirm({ title: 'Delete', message: `Delete ${what}?`, confirmLabel: 'Delete', destructive: true }).then((answer) => {
                      if (!answer.confirmed) return;
                      void change(async () => {
                        await removePersonalEntry(space.id, entry.path);
                        if (path === entry.path || path.startsWith(`${entry.path}/`)) open(parentOf(entry.path));
                      });
                    });
                  }}
                >
                  <Trash2 size={12} />
                </IconButton>
              </li>
            ))}
          </ul>
        </aside>
        <main className="min-w-0 flex-1 overflow-y-auto p-6">
          {!isFile && (
            <div className="flex max-w-3xl flex-col gap-4">
              <p className="text-ui text-ink-faint">Open a page, or make a new one.</p>
              <RemovedFiles spaceId={space.id} busy={busy} restore={(id) => change(() => restorePersonalRemoved(space.id, id))} />
            </div>
          )}
          {isFile && (
            <div className="mx-auto flex max-w-3xl flex-col gap-3">
              <div className="flex items-center gap-2">
                <h1 className="min-w-0 flex-1 truncate text-title font-semibold text-ink">{nameOf(path)}</h1>
                <Button
                  size="sm"
                  leadingIcon={<History size={13} />}
                  onClick={() =>
                    void (versions
                      ? Promise.resolve(setVersions(null))
                      : listPersonalVersions(space.id, path).then(setVersions, () => setError('The versions could not be read.')))
                  }
                >
                  Versions
                </Button>
                {editing ? (
                  <>
                    <Button
                      size="sm"
                      onClick={() => {
                        setText(saved);
                        setEditing(false);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button size="sm" variant="primary" disabled={busy || text === saved} onClick={() => void change(() => savePersonalFile(space.id, path, text))}>
                      Save
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="primary" onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                )}
              </div>
              {versions && (
                <ul className="flex flex-col gap-0.5 rounded-sm border border-line p-2 text-ui" data-testid="personal-space-versions">
                  {versions.length === 0 && <li className="text-ink-faint">This page has no earlier version yet.</li>}
                  {versions.map((version) => (
                    <li key={version.version} className="flex items-center gap-2">
                      <button
                        type="button"
                        className="text-ink-muted hover:text-ink hover:underline"
                        onClick={() =>
                          void readPersonalVersion(space.id, path, version.version).then(
                            (content) => setShown({ version: version.version, content }),
                            () => setError('That version could not be read.'),
                          )
                        }
                      >
                        Version {version.version}
                      </button>
                      <span className="text-meta text-ink-faint">{formatRelativeTime(version.savedAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {shown && (
                <div className="flex flex-col gap-2 rounded-sm border border-line p-3">
                  <div className="flex items-center gap-2 text-ui">
                    <span className="font-semibold text-ink">Version {shown.version}</span>
                    <span className="ml-auto flex gap-2">
                      <Button size="sm" onClick={() => setShown(null)}>
                        Close
                      </Button>
                      <Button size="sm" disabled={busy} onClick={() => void change(() => savePersonalFile(space.id, path, shown.content))}>
                        Restore this version
                      </Button>
                    </span>
                  </div>
                  <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-meta text-ink-muted">{shown.content}</pre>
                </div>
              )}
              {editing ? (
                <textarea
                  aria-label={`Text of ${nameOf(path)}`}
                  className="min-h-[60vh] w-full rounded-sm border border-line-strong bg-surface p-3 font-mono text-ui text-ink"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              ) : path.toLowerCase().endsWith('.md') ? (
                <Markdown>{saved}</Markdown>
              ) : (
                <pre className="whitespace-pre-wrap text-ui text-ink">{saved}</pre>
              )}
            </div>
          )}
        </main>
      </div>
      {/* Keyed by the question, so each one starts from its own first text. */}
      {asking && <NameDialog key={asking.title} question={asking} onClose={() => setAsking(null)} />}
    </div>
  );
}
