import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Banner, Button, Surface, TextField, useConfirm } from '../../../shared/components';
import { SlotBoundary } from '../../../shared/components/SlotBoundary';
import { copyToClipboard } from '../../../lib/clipboard';
import { useAppRegistry } from '../../../core/registry';
import { MarketplaceSection } from '../../settings/components/MarketplaceSection';
import { DeploymentRow } from '../../settings/components/DeploymentRow';
import { RowArrival } from '../../settings';
import { GitHubConnectionRow } from './GitHubConnectionRow';
import { SaveBar, type SaveBarState } from './SaveBar';
import {
  auditStatus,
  notSavedNote,
  retentionInForce,
  signOnStatus,
  unsavedStatus,
  type RowStatusText,
} from '../utils/row-status';
import {
  saveSettings,
  syncNow,
  syncOutcomeError,
  testOidc,
  SettingsProblems,
  type LastSync,
  type OidcTest,
  type OidcVerification,
  type SettingStatus,
  type SyncNowResult,
  type SyncStatus,
} from '../services/setup.api';

/** A value to paste elsewhere, with the one button such a value needs. */
function CopyValue({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = async () => {
    // `copyToClipboard` answers false for every ordinary reason a copy does
    // not land (no secure context, no focus, no clipboard at all); the button
    // says so rather than pretending.
    const landed = await copyToClipboard(value);
    setState(landed ? 'copied' : 'failed');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1500);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 break-all rounded bg-surface px-2 py-1 font-mono text-meta text-ink">
        {value}
      </code>
      <Button type="button" variant="outline" size="sm" onClick={() => void copy()} aria-label={label}>
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy' : 'Copy'}
      </Button>
    </div>
  );
}

/** "main updated, ali/x up to date" — the per-branch outcomes as one phrase. */
function describeOutcomes(results: LastSync['results']): string {
  if (results.length === 0) return 'nothing to update yet';
  const word = (r: LastSync['results'][number]): string => {
    switch (r.outcome) {
      case 'up-to-date':
        return 'up to date';
      case 'not-cloned':
        return 'not set up on this server yet';
      case 'remote-gone':
        return 'deleted on the host';
      default:
        return r.outcome;
    }
  };
  return results.map((r) => `${r.branch} ${word(r)}`).join(', ');
}

/** Copy for each setting: what it is, in the words of someone who has to fill it in. */
const FIELDS: Record<
  string,
  {
    label: string;
    help: string;
    placeholder?: string;
    advanced?: boolean;
    /** An on/off setting, shown as a checkbox and saved as `true` / `false`; `on` is what an unset one means. */
    toggle?: { on: boolean };
  }
> = {
  kbDirName: {
    label: 'Folder name',
    help: 'What the repository folder is called inside each workspace. Cosmetic; leave it as it is.',
    placeholder: 'knowledge-base',
    advanced: true,
  },
  kbSyncSecret: {
    label: 'Hook secret',
    help: 'Lets your git host tell this deployment when the repository changes, so changes made there show up here right away. Add a webhook, action or pipeline step that calls POST /api/sync/<branch> with this value as a bearer token. Optional: without it, only an administrator can bring in updates. Stored encrypted, and never shown again.',
    placeholder: 'A long random string',
    advanced: true,
  },
  // The three roots are NOT under Advanced: a repository whose skills live in
  // `skills/` connected fine, got an empty `Skills/` scaffolded beside it and
  // imported nothing — a choice that has to be seen to be made.
  knowledgeBaseDir: {
    label: 'Knowledge folder',
    help: 'The top-level folder in the repository that holds the knowledge. Change it only to read a repository laid out by someone else.',
    placeholder: 'KnowledgeBase',
  },
  skillsDir: {
    label: 'Skills folder',
    help: 'The top-level folder that holds shared skills. The three folder names must differ. Case matters: skills and Skills are different folders.',
    placeholder: 'Skills',
  },
  pluginsDir: {
    label: 'Plugins folder',
    help: 'The top-level folder that holds plugins. The three folder names must differ.',
    placeholder: 'Plugins',
  },
  retireMergedBranches: {
    label: 'Remove branches left over from merged change requests',
    help: 'Removes, on its own, a draft whose change request was merged but which is still there: every commit on it is already on the main branch and no request is open from or into it. Runs at startup and whenever the server checks for deleted branches. Merging a change request removes its draft either way. Applies without a restart.',
    advanced: true,
    toggle: { on: true },
  },
  oidcIssuerUrl: {
    label: 'Provider address',
    help: 'From your identity provider. Entra, Okta, Google Workspace, Auth0 and others all publish one.',
    placeholder: 'https://login.microsoftonline.com/<tenant>/v2.0',
  },
  oidcClientId: {
    label: 'Application ID',
    help: 'From the application you registered with the provider.',
  },
  oidcClientSecret: {
    label: 'Application secret',
    help: 'Issued alongside the application ID. Stored encrypted, and never shown again.',
  },
  oidcScopes: {
    label: 'Scopes',
    help: 'Leave blank unless your provider asked for something specific.',
    placeholder: 'openid profile email',
    advanced: true,
  },
  oidcProviderLabel: {
    label: 'Sign-in button text',
    help: 'What the button on the sign-in page says.',
    placeholder: 'Single sign-on',
    advanced: true,
  },
  allowedEmailDomains: {
    label: 'Allowed email domains',
    help: 'Only people with an address at these domains can sign in through this provider. Separate several with commas. Leave blank to allow any address: safe with a provider that only serves your organisation, risky with one that does not.',
    placeholder: 'example.com',
  },
  auditRetentionDays: {
    label: 'Keep events for',
    help: 'How many days an agent’s recorded calls stay in the Audit log before they are removed. Leave it blank, or enter 0, to keep them forever. Applies without a restart.',
    placeholder: 'forever',
  },
  objectStorageBucket: {
    label: 'Bucket',
    help: 'The name of the bucket the files are kept in. With no bucket there is no object storage. Do not remove it while files are kept there: they can no longer be opened until it is set again.',
    placeholder: 'my-company-files',
  },
  objectStorageEndpoint: {
    label: 'Service address',
    help: 'The address of the storage service. Leave blank for Amazon S3.',
    placeholder: 'https://s3.example.com',
  },
  objectStorageRegion: {
    label: 'Region',
    help: 'The region of the bucket. Many services other than Amazon S3 ignore it.',
    placeholder: 'us-east-1',
  },
  objectStorageAccessKeyId: {
    label: 'Access key ID',
    help: 'The key this deployment signs in to the service with. It needs to read, write, list and delete objects and their versions in the bucket. Leave both keys blank when the server gets its access another way, such as a role.',
  },
  objectStorageSecretAccessKey: {
    label: 'Secret access key',
    help: 'Issued alongside the access key ID. Stored encrypted, and never shown again.',
  },
  objectStorageMaxFileMb: {
    label: 'Largest file (MB)',
    help: 'The most one file kept in the object storage may be, in megabytes. It is also the most one upload may be. A file is held in memory while it is saved, so keep this well below the server’s memory.',
    placeholder: '100',
  },
  objectStorageMinFileMb: {
    label: 'Smallest file kept there (MB)',
    help: 'In a space kept in git, a file that is not text goes to the object storage from this size, in megabytes, and stays in git below it. A personal space keeps every such file there.',
    placeholder: '1',
    advanced: true,
  },
  objectStoragePathStyle: {
    label: 'Path-style addresses',
    help: 'Enter true or false. Blank means true when a service address is set and false for Amazon S3, which is right for nearly every service.',
    placeholder: 'true or false',
    advanced: true,
  },
  objectStoragePrefix: {
    label: 'Folder in the bucket',
    help: 'Keeps this deployment’s files under one folder of the bucket, for a bucket that holds other things too. Changing it later hides the files saved before.',
    placeholder: 'hexis',
    advanced: true,
  },
};

/**
 * The answers the sign-in check proves. Editing one invalidates its result on
 * screen; the scopes, the button text and the allowed domains are not among
 * them, and the server never re-checks a save that changes only those.
 */
const OIDC_KEYS = ['oidcIssuerUrl', 'oidcClientId', 'oidcClientSecret'];

/** How the configuration in effect is labelled. */
const OIDC_VERIFICATION_LABEL: Record<OidcVerification, string> = {
  verified: 'Verified',
  unverified: 'Unverified — sign in once to confirm',
  'not-configured': 'Not configured',
  unrecordable: 'Not recorded — set SECRETS_ENC_KEY to keep verification',
};

/** The three root folder fields, which render together. */
const LAYOUT_KEYS: readonly string[] = ['knowledgeBaseDir', 'skillsDir', 'pluginsDir'];
const isLayoutKey = (key: string): boolean => LAYOUT_KEYS.includes(key);

/** The rows this form holds, in the order they are shown. */
const SECTIONS: { id: SettingStatus['section']; title: string; blurb: string }[] = [
  {
    id: 'knowledge-base',
    title: 'Folders and updates',
    blurb:
      'The folder names of a deployment that was set up before spaces, and the hook a git host calls when a repository changes there. A repository is connected in its space, under the space’s settings.',
  },
  {
    id: 'sign-in',
    title: 'Single sign-on',
    blurb:
      'Optional, and you can add it later. Lets people sign in with the account they already have instead of a password.',
  },
  {
    id: 'audit',
    title: 'Audit log',
    blurb:
      'The Audit log records which tools, skills and capabilities each connected agent uses. Choose how long those records are kept; unset, they are kept forever.',
  },
  {
    id: 'object-storage',
    title: 'Object storage',
    blurb:
      'Optional. A bucket of any service that speaks S3, where large files that are not text (images, PDFs, videos) are kept instead of in git or the database. People and agents open those files as any other. Saving checks that the bucket can be written, read and deleted from, and applies without a restart.',
  },
];

/** One of the form's sections: one row with a Save of its own. */
type Section = SettingStatus['section'];

/** The two ways of signing in the section can show, when the distribution runs one. */
type SignInTab = 'managed' | 'own';

/**
 * A section's fields. Alone in their section they are its content as it has
 * always been; beside a distribution's tab they are the panel of theirs, so
 * the tab that names them has something to name.
 */
function SectionFields({
  panel,
  children,
}: {
  /** The tab these fields are the panel of. Null: no tabs. */
  panel: { group: 'sign-in'; id: string } | null;
  children: ReactNode;
}) {
  if (panel === null) return <>{children}</>;
  return (
    <div
      role="tabpanel"
      id={`${panel.group}-panel-${panel.id}`}
      aria-labelledby={`${panel.group}-tab-${panel.id}`}
      className="space-y-6"
    >
      {children}
    </div>
  );
}

/**
 * The distribution's panel sits inside the row's form, and a browser
 * submits a form when Enter is pressed in any text input in it: a save of
 * the row, from a field that had nothing to do with it. Held here once, so
 * no panel has to remember: Enter in one of its inputs is the panel's own
 * key. A text area keeps its new line and a button its press, neither of
 * which submits anything.
 */
function keepEnterFromTheForm(event: KeyboardEvent<HTMLElement>) {
  if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
}

interface Props {
  settings: SettingStatus[];
  /** Re-read the status after a save, so the page shows what is in effect. */
  onSaved(): void;
  /**
   * The remote-sync facts to show beside the sync secret: the address a hook
   * calls, and what the last call did. Absent on a build without the module.
   */
  sync?: SyncStatus;
  /** Whether the single sign-on configuration in effect is proven. Absent from an older server. */
  oidcVerification?: OidcVerification;
  /**
   * Rows the Deployment page adds below the form's own and Marketplace, above
   * the list of what the environment sets: the page's rows are one column.
   */
  trailingRows?: ReactNode;
}

/**
 * The deployment's settings that are a form: the rows of the Deployment
 * page that are saved, each with a Save of its own, followed by the rows
 * that act at once (the GitHub connection, Marketplace, and what the page
 * adds).
 *
 * A deployment has nothing to be set up before it can be used (D114), so
 * there is no first-run screen: this is where an admin changes a default.
 * It never displays a stored secret, and it does not let anyone overwrite a
 * value the environment supplies: those are listed as locked, naming the
 * variable to change instead. That keeps a browser from silently outranking
 * the infrastructure config someone is reviewing in a repo, which is the
 * same rule the server enforces.
 */
export function SetupScreen({ settings, onSaved, sync, oidcVerification, trailingRows }: Props) {
  /** Whether a setting is a secret: one with no stored value to show. */
  const isSecret = (key: string) => settings.find((s) => s.key === key)?.secret !== false;
  const [draft, setDraft] = useState<Record<string, string>>({});
  /**
   * Back from GitHub: the GitHub row opens on arrival, so no row the address
   * also names by its anchor opens beside it. Read here, before that row
   * takes the outcome off the address.
   */
  const [backFromGitHub] = useState(() => new URLSearchParams(window.location.search ?? '').has('github'));
  const [syncing, setSyncing] = useState(false);
  /** What the last "Update now" from THIS page came back with (a failure to ask is `error`). */
  const [syncResult, setSyncResult] = useState<SyncNowResult | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  /**
   * The message lines, one per row: a reason a row's save was refused sits
   * in that row, above its Save bar, until that row says something else;
   * another row's save is not news about it.
   */
  const [errors, setErrors] = useState<Partial<Record<Section, string>>>({});
  const setError = (message: string | null, row: Section) => {
    setErrors((current) => {
      const next = { ...current };
      if (message === null) delete next[row];
      else next[row] = message;
      return next;
    });
  };
  const [saving, setSaving] = useState(false);
  /** The row whose save is under way. */
  const [savingRow, setSavingRow] = useState<Section | null>(null);
  /** What each row's last save did, kept per row until that row is edited again. */
  const [rowResult, setRowResult] = useState<Partial<Record<Section, 'saved' | 'restart' | 'failed'>>>({});
  /** Settle one row's result (`null` forgets it), leaving every other row's as it is. */
  const settleRow = (row: Section | undefined, kind: 'saved' | 'restart' | 'failed' | null) => {
    if (row === undefined) return;
    setRowResult((current) => {
      const next = { ...current };
      if (kind === null) delete next[row];
      else next[row] = kind;
      return next;
    });
  };
  const [restartRequired, setRestartRequired] = useState(false);
  /** Each row's answer to its save, just above its Save bar. */
  const rowAnswers = useRef<Partial<Record<Section, HTMLDivElement | null>>>({});
  /** The row whose answer is brought into view: a new object per save, so the same row twice scrolls twice. */
  const [scrollTo, setScrollTo] = useState<{ to: Section } | null>(null);
  useEffect(() => {
    if (scrollTo) rowAnswers.current[scrollTo.to]?.scrollIntoView?.({ block: 'nearest' });
  }, [scrollTo]);
  const [oidcTest, setOidcTest] = useState<OidcTest | null>(null);
  const [oidcTesting, setOidcTesting] = useState(false);
  /** The staleness guard for the sign-in answers: a result describes the answers as they were when the request left. */
  const oidcEpoch = useRef(0);
  /**
   * A verification state newer than the one the host last passed in — what a
   * save or a test just answered. Dropped for good the moment the host passes
   * in anything new (its own refresh supersedes it, even one that comes back
   * to the value it replaced) and when a sign-in field is edited.
   */
  const [latest, setLatest] = useState<OidcVerification | null>(null);
  const [hostVerification, setHostVerification] = useState(oidcVerification);
  if (hostVerification !== oidcVerification) {
    // Adjusting state to a changed prop during render, rather than in an
    // effect: React re-renders at once, before anything stale is painted.
    setHostVerification(oidcVerification);
    setLatest(null);
  }
  const verification = latest ?? oidcVerification;
  const confirm = useConfirm();
  /**
   * The provider values Remove takes away: the saved ones. None while the
   * environment sets the provider address, since removing the rest would not
   * take the provider away, or the secret, which stays paired with the saved
   * address and is changed only there, so the server refuses the removal.
   * A saved application id or secret with no provider address saved is
   * offered too: a blank field leaves a saved value alone, and a secret left
   * behind would be paired with whichever address is saved next.
   */
  const sourceOf = (key: string) => settings.find((s) => s.key === key)?.source;
  const removableOidc =
    sourceOf('oidcIssuerUrl') !== 'env' && sourceOf('oidcClientSecret') !== 'env'
      ? settings.filter((s) => OIDC_KEYS.includes(s.key) && s.source === 'stored').map((s) => s.key)
      : [];

  /**
   * Whether the server would leave this typed value alone: a blank, for a
   * setting whose blank does not put its default back. Such a blank is no
   * answer, so it is neither an edit nor sent.
   */
  const leftAlone = (key: string, typed: string) =>
    typed.trim() === '' && settings.find((s) => s.key === key)?.blankMeansDefault !== true;
  /** The typed answers a save would store: the draft, less the blanks the server leaves alone. */
  const answers = Object.fromEntries(Object.entries(draft).filter(([key, typed]) => !leftAlone(key, typed)));

  const editable = settings.filter((s) => s.source !== 'env');
  const fromEnv = settings.filter((s) => s.source === 'env');

  /**
   * The distribution's own way of signing in, when it runs one, and which of
   * the two tabs is open. The section opens on the way that is in effect: the
   * deployment's own provider once it has one, the distribution's until then.
   * Chosen once, from what was stored when the screen opened, so typing an
   * issuer does not move the reader to another tab.
   */
  const { signInOption } = useAppRegistry();
  const ownProviderConfigured = OIDC_KEYS.every((key) => settings.find((s) => s.key === key)?.configured === true);
  const [signInTab, setSignInTab] = useState<SignInTab>(ownProviderConfigured ? 'own' : 'managed');

  /**
   * Whether the form has a place for this field at all: it is the admin's to
   * edit and the form draws it. A field on a tab that is not open still
   * counts: the tab is opened for it (see `showProblems`), where a field
   * the form never draws has nowhere to be shown.
   */
  const hasPlace = (key: string) => FIELDS[key] !== undefined && editable.some((s) => s.key === key);

  /**
   * Put a refused save's problems where the reader will see them. EVERY
   * problem ends up on screen, which is the one property this function is
   * for: one about a field the form draws is said in its row, with the tab
   * it lives on opened; one about a field the form does not draw goes to
   * the row's message line. A save that failed must never look like a save
   * that did nothing. A row's save adds to what other rows were refused
   * (its own were cleared when it started).
   */
  function showProblems(found: Record<string, string>, row: Section) {
    setProblems((current) => ({ ...current, ...found }));
    const placed = Object.keys(found).filter(hasPlace);
    if (signInOption && placed.some((key) => settings.find((s) => s.key === key)?.section === 'sign-in')) {
      setSignInTab('own');
    }
    const unplaced = Object.entries(found).filter(([key]) => !hasPlace(key));
    if (unplaced.length > 0) setError(unplaced.map(([, message]) => message).join(' '), row);
  }

  /** The row a setting is saved by. */
  const sectionOf = (key: string): Section | undefined => settings.find((s) => s.key === key)?.section;

  /** Of a set of typed answers, those one row's Save sends. */
  const inRow = (typed: Record<string, string>, row: Section) =>
    Object.fromEntries(Object.entries(typed).filter(([key]) => sectionOf(key) === row));

  /**
   * Whether the draft holds an edit of this setting that a save would send:
   * a value other than the one stored (any value for a secret, which has none
   * to show).
   */
  const isEdit = (key: string): boolean => {
    const typed = draft[key];
    if (typed === undefined || leftAlone(key, typed)) return false;
    const stored = settings.find((s) => s.key === key)?.value ?? '';
    if (isSecret(key)) return typed.trim() !== '';
    const toggle = FIELDS[key]?.toggle;
    if (toggle) {
      const on = (raw: string) => (raw === '' ? toggle.on : raw !== 'false');
      return on(typed) !== on(stored);
    }
    return typed.trim() !== stored.trim();
  };

  /** The labels of what one row holds unsaved, in the form's order. */
  const rowEdits = (row: Section): string[] => {
    return settings
      .filter((s) => s.section === row && s.source !== 'env' && isEdit(s.key))
      .map((s) => FIELDS[s.key]?.label ?? s.key);
  };

  /** What a form row says while closed, about what is saved. */
  const savedStatus = (row: Section): RowStatusText => {
    const stored = (key: string) => settings.find((s) => s.key === key)?.value;
    switch (row) {
      case 'knowledge-base':
        // Nothing here has to be answered: the row says whether anything was changed.
        return {
          text: settings.some((s) => s.section === 'knowledge-base' && s.source === 'stored') ? 'Changed from the defaults' : 'Defaults',
        };
      case 'sign-in':
        return signOnStatus(verification, stored('oidcProviderLabel'));
      case 'audit':
        return auditStatus(stored('auditRetentionDays'));
      case 'object-storage':
        return {
          text: settings.some((s) => s.key === 'objectStorageBucket' && s.configured)
            ? `Files kept in the bucket ${stored('objectStorageBucket') ?? ''}`.trimEnd()
            : 'Not set up',
        };
    }
  };

  /** The closed row's status: what is saved, or that an edit waits on top of it. */
  const rowStatus = (row: Section): RowStatusText =>
    rowEdits(row).length > 0 ? unsavedStatus(savedStatus(row)) : savedStatus(row);

  /** Where one row's Save bar stands. */
  const barState = (row: Section, rowFields: SettingStatus[]): SaveBarState => {
    if (savingRow === row) return { kind: 'saving' };
    const edits = rowEdits(row);
    const result = rowResult[row] ?? null;
    if (edits.length > 0) {
      if (result === 'failed') return { kind: 'failed' };
      const only = rowFields.length === 1 ? rowFields[0] : null;
      // "Still <value>" names the row's one field.
      const single = only && isEdit(only.key)
        ? {
            inForce:
              only.key === 'auditRetentionDays'
                ? retentionInForce(only.value)
                : only.value?.trim() || 'not set',
          }
        : null;
      return { kind: 'edit', note: notSavedNote(edits, single) };
    }
    return result === 'saved' || result === 'restart' ? { kind: result } : { kind: 'idle' };
  };

  function set(key: string, value: string) {
    setDraft((d) => ({ ...d, [key]: value }));
    // What the row's last save did is no longer the news once it is edited again.
    settleRow(sectionOf(key), null);
    // The message described the old value; keeping it beside a new one would
    // be a complaint about something the reader already fixed.
    setProblems((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    if (OIDC_KEYS.includes(key)) {
      oidcEpoch.current++;
      setOidcTest(null);
      // A test's "Verified" was about the values before this edit.
      setLatest(null);
    }
  }

  /**
   * "Test sign-in configuration": the check a save runs, on the values typed
   * (the server falls back to those in effect). Nothing is saved.
   */
  async function runOidcTest() {
    setOidcTesting(true);
    setError(null, 'sign-in');
    const epoch = oidcEpoch.current;
    const fields = Object.fromEntries(Object.entries(draft).filter(([key]) => OIDC_KEYS.includes(key)));
    try {
      const result = await testOidc(fields);
      if (epoch !== oidcEpoch.current) return;
      setOidcTest(result);
      if (result.oidcVerification) setLatest(result.oidcVerification);
    } catch (err) {
      if (epoch === oidcEpoch.current) {
        setOidcTest({ ok: false, error: err instanceof Error ? err.message : 'Could not test the sign-in configuration.' });
      }
    } finally {
      setOidcTesting(false);
    }
  }

  /**
   * Remove the saved provider, once the admin confirms it through the app's
   * confirmation dialog: its address, application ID and secret go, and the
   * sign-in page stops offering it at once. Nothing is probed.
   */
  async function removeOidc() {
    if (saving || oidcTesting) return;
    const { confirmed } = await confirm({
      title: 'Remove single sign-on',
      message: 'Remove single sign-on? The sign-in page stops offering it at once. Accounts it created are kept.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!confirmed) return;
    setSaving(true);
    setError(null, 'sign-in');
    // Another row's reasons are about values this removal does not touch.
    setProblems((current) => Object.fromEntries(Object.entries(current).filter(([key]) => sectionOf(key) !== 'sign-in')));
    try {
      const result = await saveSettings(Object.fromEntries(removableOidc.map((key) => [key, null])));
      oidcEpoch.current++;
      setOidcTest(null);
      setDraft((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !OIDC_KEYS.includes(key))));
      if (result.oidcVerification) setLatest(result.oidcVerification);
      onSaved();
    } catch (err) {
      if (err instanceof SettingsProblems) showProblems(err.problems, 'sign-in');
      else setError(err instanceof Error ? err.message : 'Could not remove single sign-on.', 'sign-in');
    } finally {
      setSaving(false);
    }
  }

  /**
   * The saved settings that name the object storage. A blank field leaves a
   * saved value alone, so taking the storage away is an action of its own.
   * Not offered while the bucket comes from the environment: it is changed there.
   */
  const OBJECT_STORAGE_REMOVED = ['objectStorageBucket', 'objectStorageAccessKeyId', 'objectStorageSecretAccessKey'];
  const removableObjectStorage =
    sourceOf('objectStorageBucket') === 'stored'
      ? settings.filter((s) => OBJECT_STORAGE_REMOVED.includes(s.key) && s.source === 'stored').map((s) => s.key)
      : [];

  async function removeObjectStorage() {
    if (saving) return;
    const { confirmed } = await confirm({
      title: 'Remove object storage',
      message:
        'Remove the object storage? Nothing is deleted from the bucket. Files kept there can no longer be opened until it is set up again, and large files are saved to git again.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!confirmed) return;
    setSaving(true);
    setError(null, 'object-storage');
    setProblems((current) => Object.fromEntries(Object.entries(current).filter(([key]) => sectionOf(key) !== 'object-storage')));
    try {
      await saveSettings(Object.fromEntries(removableObjectStorage.map((key) => [key, null])));
      setDraft((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !OBJECT_STORAGE_REMOVED.includes(key))));
      onSaved();
    } catch (err) {
      if (err instanceof SettingsProblems) showProblems(err.problems, 'object-storage');
      else setError(err instanceof Error ? err.message : 'Could not remove the object storage.', 'object-storage');
    } finally {
      setSaving(false);
    }
  }

  /** What a sign-in test came back with, in words. */
  function describeOidcTest(result: OidcTest): string {
    switch (result.outcome) {
      case 'verified':
        return 'Verified. The provider accepted the application ID and secret.';
      case 'issuer-verified':
        return 'The provider address is a sign-in provider. Enter the application ID and secret to check them too.';
      default:
        return result.error ?? 'The sign-in configuration could not be checked.';
    }
  }

  /**
   * The test button, its answer and the verification label: beside the
   * provider fields, or on its own when every one of them is set by the
   * environment.
   */
  function renderOidcPanel() {
    return (
      <Surface tone="sunken" radius="md" className="p-4">
        {verification && (
          <p className="mb-3 text-detail text-ink-muted">
            Status:{' '}
            <span
              data-testid="oidc-verification"
              className={`font-medium ${
                verification === 'verified'
                  ? 'text-ok'
                  : verification === 'unverified'
                    ? 'text-wait'
                    : 'text-ink-faint'
              }`}
            >
              {OIDC_VERIFICATION_LABEL[verification]}
            </span>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void runOidcTest()}
            disabled={oidcTesting || saving}
          >
            {oidcTesting ? 'Checking…' : 'Test sign-in configuration'}
          </Button>
          <span className="text-meta text-ink-faint">
            Checks the provider address, then the application ID and secret, with the provider.
          </span>
        </div>
        {oidcTest && (
          <p
            role="status"
            className={`mt-3 text-detail ${
              oidcTest.ok ? 'text-ok' : oidcTest.outcome === 'unverified' ? 'text-wait' : 'text-danger'
            }`}
          >
            {describeOidcTest(oidcTest)}
          </p>
        )}
        {removableOidc.length > 0 && (
          <div className="mt-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void removeOidc()}
              disabled={oidcTesting || saving}
            >
              Remove single sign-on
            </Button>
          </div>
        )}
      </Surface>
    );
  }

  async function runSync() {
    setSyncing(true);
    setSyncResult(null);
    try {
      setSyncResult(await syncNow());
      // The status carries the last-sync record; refetch so it shows this one.
      onSaved();
    } catch (err) {
      setSyncResult({
        ok: false,
        results: [],
        error: err instanceof Error ? err.message : 'Couldn’t get the latest changes.',
      });
    } finally {
      setSyncing(false);
    }
  }

  /** Beside the sync secret: the address a hook calls, what the last call did, and a button to make one. */
  function renderSyncPanel() {
    if (!sync) return null;
    const last = sync.last;
    return (
      <Surface tone="surface" radius="md" className="mt-3 space-y-3 border border-line p-3">
        <div className="space-y-1.5">
          <span className="text-meta font-medium text-ink">Address for the hook</span>
          <CopyValue value={`${sync.url}/<branch>`} label="Copy the hook address" />
          <p className="text-meta text-ink-faint">
            Replace <code className="font-mono">&lt;branch&gt;</code> with the branch that changed;
            send the secret as a bearer token.
          </p>
        </div>
          <div className="space-y-2">
            <p role="status" className="text-meta text-ink-muted">
              {last
                ? `Last update ${new Date(last.at).toLocaleString()} by ${last.by}: ${describeOutcomes(last.results)}.`
                : 'No updates since this server started.'}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void runSync()}
                disabled={syncing}
              >
                {syncing ? 'Updating…' : 'Update now'}
              </Button>
              <span className="text-meta text-ink-faint">
                Gets the latest changes from your git host now, the same as the hook does.
              </span>
            </div>
            {syncResult && (
              <p
                role="status"
                // One line per failed branch: the server's sentences are
                // joined with newlines and rendered as such.
                className={`whitespace-pre-line text-detail ${syncResult.ok ? 'text-ok' : 'text-danger'}`}
              >
                {syncResult.error
                  ? syncResult.error
                  : syncResult.ok
                    ? `Updated: ${describeOutcomes(syncResult.results)}.`
                    : (syncResult.results
                        .map(syncOutcomeError)
                        .filter((e): e is string => !!e)
                        .join('\n') ||
                      `Not fully updated: ${describeOutcomes(syncResult.results)}.`)}
              </p>
            )}
          </div>
      </Surface>
    );
  }

  /** A row's submit: its Save sends that row only. */
  async function submit(e: FormEvent, row: Section) {
    e.preventDefault();
    // A save during a sign-in check would clear the draft the check is about.
    if (saving || oidcTesting) return;
    setSaving(true);
    setSavingRow(row);
    settleRow(row, null);
    setError(null, row);
    // Another row's messages are about values this save does not send.
    setProblems((current) => Object.fromEntries(Object.entries(current).filter(([key]) => sectionOf(key) !== row)));
    /** Forgets what this save sent, and only that: another row's edits stay as typed. */
    const sent = new Set(Object.keys(inRow(answers, row)));
    try {
      const result = await saveSettings(inRow(answers, row));
      setRestartRequired(result.restartRequired);
      setDraft((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !sent.has(key))));
      settleRow(row, result.restartRequired ? 'restart' : 'saved');
      if (result.oidcVerification) setLatest(result.oidcVerification);
      onSaved();
    } catch (err) {
      if (err instanceof SettingsProblems) showProblems(err.problems, row);
      else setError(err instanceof Error ? err.message : 'Could not save these settings.', row);
      settleRow(row, 'failed');
    } finally {
      setSaving(false);
      setSavingRow(null);
      // A row's answer is the last thing above its bar, which stays at the
      // bottom of the window while the row runs past it: brought up, it is
      // read above the bar rather than under it. It scrolls once the answer
      // is drawn (the effect on `scrollTo`), never on a frame that can come
      // first: a first refusal's notice is not on the page until then.
      setScrollTo({ to: row });
    }
  }

  /**
   * The reasons the server gave for refusing values of one row, in one
   * notice directly above its Save bar, where the reader who just pressed
   * Save is looking. Each field keeps `aria-invalid` and points at its line.
   */
  function rowProblems(row: Section) {
    const found = Object.entries(problems).filter(([key]) => hasPlace(key) && sectionOf(key) === row);
    if (found.length === 0) return null;
    return (
      <Banner tone="danger" role="alert" data-testid={`row-problems-${row}`}>
        {found.map(([key, message]) => (
          <p key={key} id={`${key}-problem`}>
            {message}
          </p>
        ))}
      </Banner>
    );
  }

  function renderField(setting: SettingStatus) {
    const copy = FIELDS[setting.key];
    if (!copy) return null;
    if (copy.toggle) {
      const raw = draft[setting.key] ?? setting.value ?? '';
      const checked = raw === '' ? copy.toggle.on : raw !== 'false';
      return (
        <div key={setting.key}>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={checked}
              onChange={(e) => set(setting.key, e.target.checked ? 'true' : 'false')}
              aria-invalid={problems[setting.key] ? true : undefined}
              aria-describedby={problems[setting.key] ? `${setting.key}-problem` : undefined}
            />
            <span className="text-detail font-medium text-ink">{copy.label}</span>
          </label>
          <p className="mt-1 text-meta text-ink-faint">{copy.help}</p>
        </div>
      );
    }
    return (
      <div key={setting.key}>
        <label className="block space-y-1.5">
          <span className="text-detail font-medium text-ink">{copy.label}</span>
          <TextField
            type={setting.secret ? 'password' : 'text'}
            autoComplete={setting.secret ? 'new-password' : 'off'}
            placeholder={
              // A configured secret has no value to show, so the field says
              // what leaving it blank means instead.
              setting.secret && setting.configured ? 'Saved. Type to replace' : copy.placeholder
            }
            value={draft[setting.key] ?? (setting.secret ? '' : (setting.value ?? ''))}
            onChange={(e) => set(setting.key, e.target.value)}
            // A blank the server would leave alone is no edit: on leaving the
            // field, it shows what is saved again rather than an empty field
            // that Save would not change.
            onBlur={() =>
              setDraft((current) => {
                const typed = current[setting.key];
                if (typed === undefined || !leftAlone(setting.key, typed)) return current;
                const rest = { ...current };
                delete rest[setting.key];
                return rest;
              })
            }
            aria-invalid={problems[setting.key] ? true : undefined}
            aria-describedby={problems[setting.key] ? `${setting.key}-problem` : undefined}
          />
        </label>
        <p className="mt-1 text-meta text-ink-faint">{copy.help}</p>
        {setting.key === 'kbSyncSecret' && renderSyncPanel()}
      </div>
    );
  }

  /**
   * A section's frame: a closed row whose own form ends with its own Save
   * bar, so Enter in a field saves that row, and what the row's save
   * answered sits in it, above the bar.
   */
  function frame(section: (typeof SECTIONS)[number], fields: SettingStatus[], content: ReactNode) {
    return (
      <DeploymentRow key={section.id} title={section.title} status={rowStatus(section.id)} testId={`row-${section.id}`}>
        <form aria-label={section.title} onSubmit={(e) => void submit(e, section.id)}>
          <SaveBar state={barState(section.id, fields)} disabled={saving || oidcTesting}>
            <div className="space-y-6">
              {content}
              {/* What the row's save answered, directly above its bar. The
                  bottom margin keeps it clear of the bar when brought into view. */}
              <div
                ref={(node) => {
                  rowAnswers.current[section.id] = node;
                }}
                className="space-y-6 empty:hidden scroll-mb-24"
              >
                {rowProblems(section.id)}
                {errors[section.id] && (
                  <Banner tone="danger" role="alert">
                    {errors[section.id]}
                  </Banner>
                )}
              </div>
            </div>
          </SaveBar>
        </form>
      </DeploymentRow>
    );
  }

  /** A panel shown in place of a section the environment sets whole: a row without Save. */
  function panelFrame(title: string, status: RowStatusText, content: ReactNode) {
    return (
      <DeploymentRow title={title} status={status}>
        <div className="space-y-4">{content}</div>
      </DeploymentRow>
    );
  }

  return (
    <div>
      <div className="w-full">
        {restartRequired && (
          <Banner tone="wait" role="status" className="mt-6">
            Saved. One of those settings only takes effect when the server starts, so restart it
            when convenient.
          </Banner>
        )}

        {/* One column of closed rows. Each form row is a form of its own
            with its own Save; the rows after them act at once and are
            outside every form. */}
        <div className="mt-6 space-y-3" data-testid="deployment-rows">
          <RowArrival.Provider value={backFromGitHub}>
          {SECTIONS.map((section) => {
            const fields = editable.filter((s) => s.section === section.id && FIELDS[s.key] !== undefined);
            // A section whose every field comes from the environment has
            // nothing to offer — the locked list at the bottom already names
            // them, and an empty heading would read as something missing.
            if (fields.length === 0) return null;
            // Two ways of signing in, each on a tab of its own.
            const tabbed = section.id === 'sign-in' && signInOption !== undefined;
            const redirectUri = (
              <p className="mt-1.5 text-meta text-ink-faint">
                Redirect URI:{' '}
                <code className="font-mono">{`${window.location.origin}/api/auth/oidc/callback`}</code>
              </p>
            );
            return frame(
              section,
              fields,
              <>
                <div>
                  <p className="mt-1 text-detail text-ink-muted">
                    {section.blurb}
                  </p>
                  {/* About the deployment's own provider: under the heading
                      when that is all the section holds, inside its tab when
                      the section has two. */}
                  {section.id === 'sign-in' && !tabbed && redirectUri}
                </div>
                {section.id === 'sign-in' && signInOption && (
                  <>
                    <div role="tablist" aria-label="How people sign in" className="flex gap-1 border-b border-line">
                      {(
                        [
                          ['managed', signInOption.label],
                          ['own', signInOption.ownProviderLabel ?? 'Your own provider'],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          id={`sign-in-tab-${id}`}
                          aria-selected={signInTab === id}
                          aria-controls={`sign-in-panel-${id}`}
                          onClick={() => setSignInTab(id)}
                          className={`-mb-px border-b-2 px-3 py-2 text-detail font-medium ${
                            signInTab === id
                              ? 'border-accent text-ink'
                              : 'border-transparent text-ink-muted hover:text-ink'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {signInTab === 'managed' && (
                      <div
                        role="tabpanel"
                        id="sign-in-panel-managed"
                        aria-labelledby="sign-in-tab-managed"
                        onKeyDown={keepEnterFromTheForm}
                      >
                        {/* The distribution's code: a throw in it costs this
                            tab, not the page. */}
                        <SlotBoundary label="sign-in panel">
                          <signInOption.Panel variant="settings" ownProviderConfigured={ownProviderConfigured} />
                        </SlotBoundary>
                      </div>
                    )}
                  </>
                )}

                {/* The section's own fields: every field it has, in ONE
                    place. With a distribution's tab beside them they are
                    the second tab's panel, there while that tab is open;
                    what was typed stays in the draft either way, so
                    switching tabs loses nothing and saves what was entered. */}
                {(!tabbed || signInTab === 'own') && (
                <SectionFields panel={tabbed ? { group: 'sign-in', id: 'own' } : null}>
                {tabbed && redirectUri}
                <SectionFields panel={null}>
                {fields
                  .filter(
                    (f) =>
                      !FIELDS[f.key]?.advanced &&
                      !isLayoutKey(f.key) &&
                      (section.id !== 'sign-in' || OIDC_KEYS.includes(f.key)),
                  )
                  .map((f) => renderField(f))}

                {/* Directly under the three answers it proves. */}
                {section.id === 'sign-in' && renderOidcPanel()}
                {section.id === 'object-storage' && removableObjectStorage.length > 0 && (
                  <div className="mt-3">
                    <Button type="button" variant="outline" size="sm" onClick={() => void removeObjectStorage()} disabled={saving}>
                      Remove object storage
                    </Button>
                  </div>
                )}
                {section.id === 'sign-in' &&
                  fields
                    .filter((f) => !FIELDS[f.key]?.advanced && !OIDC_KEYS.includes(f.key))
                    .map((f) => renderField(f))}

                </SectionFields>

                {/* The layout: the three root folders, in the main section. */}
                {fields.filter((f) => isLayoutKey(f.key)).map((f) => renderField(f))}

                {/* Everything most deployments never touch, out of the way
                    but not hidden: a provider with unusual scopes does need
                    those. Closed by default, because leaving them open makes
                    a two-field form look like a seven-field one. */}
                {fields.some((f) => FIELDS[f.key]?.advanced) && (
                  <details
                    // Forced open when something inside it is wrong: a message
                    // about it must not point into a box the reader has no
                    // reason to open.
                    open={fields.some((f) => FIELDS[f.key]?.advanced && problems[f.key])}
                    className="group rounded-md border border-line bg-sunken px-3.5 py-2.5"
                  >
                    <summary className="cursor-pointer list-none text-detail font-medium text-ink-muted marker:hidden hover:text-ink">
                      Advanced
                      <span className="ml-1.5 text-meta text-ink-faint">
                        (sensible defaults; open only if you need to change one)
                      </span>
                    </summary>
                    <div className="mt-4 space-y-6">
                      {fields.filter((f) => FIELDS[f.key]?.advanced).map((f) => renderField(f))}
                    </div>
                  </details>
                )}

                {/* The sync panel normally hangs off the secret's field. When
                    the secret comes from the environment that field is in the
                    locked list below, not here — but the address, the last
                    update and Update now are about the deployment, not the secret,
                    and an admin with an env-set secret needs them just as much. */}
                {section.id === 'knowledge-base' &&
                  sync &&
                  !fields.some((f) => f.key === 'kbSyncSecret') &&
                  renderSyncPanel()}
                </SectionFields>
                )}
              </>,
            );
          })}


          {/* When EVERY knowledge-base setting comes from the environment the
              section above does not render at all, and the sync panel that
              normally lives inside it would vanish with it. The panel is
              about the deployment, not about any one editable field, so it
              gets its own place here in that case. */}
          {sync &&
            editable.every((s) => s.section !== 'knowledge-base') &&
            panelFrame(
              'Updates from your git host',
              { text: 'Set by the environment' },
              <>
                <p className="mt-1 text-detail text-ink-muted">
                  The folder names and the hook secret are set by the environment. The hook that brings in
                  updates from your git host is still yours to wire up and check on here.
                </p>
                {renderSyncPanel()}
              </>,
            )}

          {/* Every sign-in setting from the environment: the section above
              does not render, but whether that configuration works is still
              the admin's to see and to test. */}
          {editable.every((s) => s.section !== 'sign-in') &&
            verification &&
            verification !== 'not-configured' &&
            panelFrame(
              'Single sign-on',
              signOnStatus(verification, settings.find((s) => s.key === 'oidcProviderLabel')?.value),
              renderOidcPanel(),
            )}

          {/* Retention from the environment: nothing to edit or save here,
              but the page still has its Audit log row and says what is in
              force. */}
          {editable.every((s) => s.section !== 'audit') &&
            fromEnv.some((s) => s.section === 'audit') &&
            panelFrame(
              'Audit log',
              auditStatus(settings.find((s) => s.key === 'auditRetentionDays')?.value),
              <p className="text-detail text-ink-muted">
                How long the Audit log keeps its records is set by this deployment&apos;s environment
                ({fromEnv.filter((s) => s.section === 'audit').map((s) => s.envVar).join(', ')}). Change it where it is set.
              </p>,
            )}

          <GitHubConnectionRow />
          <MarketplaceSection />
          {trailingRows}
          </RowArrival.Provider>
        </div>

        {fromEnv.length > 0 && (
          <Surface tone="sunken" radius="md" className="mt-10 p-4">
            <h2 className="text-label font-semibold uppercase text-ink-faint">
              Set by the environment
            </h2>
            <p className="mt-1.5 text-meta text-ink-muted">
              These already have a value from this deployment&apos;s configuration, which takes
              precedence over anything saved here. Change them where they are set.
            </p>
            <ul className="mt-3 space-y-1">
              {fromEnv.map((s) => (
                <li key={s.key} className="font-mono text-meta text-ink-muted">
                  {s.envVar}
                </li>
              ))}
            </ul>
          </Surface>
        )}
      </div>
    </div>
  );
}
