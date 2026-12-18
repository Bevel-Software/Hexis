import { and, eq, inArray } from 'drizzle-orm';
import { logger } from '../../shared/logging.js';

const log = logger('settings');
import type { Database } from '../database/index.js';
import { deploymentSettings } from '../database/index.js';
import {
  DEFAULT_KB_LAYOUT,
  type KbLayout,
  parseRetentionWindow,
  validateKbLayout,
  validateKbRootName,
} from '@bevel-software/platform-shared';
import { createHmac } from 'node:crypto';
import { TokenCrypto } from '../../shared/token-crypto.js';
import { parseEmailDomainList } from '../../shared/email-domains.js';
import type { Followed, ISignal, SignalTopic } from '../../contracts/state/index.js';
import { assertKbDirNameFree, hasControlCharacter } from '../kb-fs/index.js';
import { normalizeIssuerUrl } from './oidc-check.js';
import { megabytesProblem } from '../file-storage/index.js';
import { GIT_MODES, isGitMode } from './repository-source.js';

/**
 * What a save names: each setting's new value, or `null` to remove a
 * `removable` one (see {@link SettingDef.removable}).
 */
export type SettingsBatch = Record<string, string | null>;

/**
 * A setting an admin may set from the setup screen instead of the environment.
 *
 * `envVar` is the name that still wins if it is set — see
 * {@link DeploymentSettingsService}. `secret` values are sealed at rest and
 * never read back out to a client.
 */
export interface SettingDef {
  key: string;
  /**
   * The environment variable that still WINS over a stored row, when there is
   * one — see {@link DeploymentSettingsService}.
   *
   * Absent for the knowledge-base layout (the three root folders and the agent
   * guide's file name): those are entered in the app and nowhere else. They had
   * variables once; a deployment that still sets one gets its value imported
   * into the saved setting on the first boot after the upgrade, and the
   * variable ignored from then on (see
   * {@link DeploymentSettingsService.importLegacyLayoutEnv}).
   */
  envVar?: string;
  /** Which block of the setup screen it belongs to. */
  section: 'knowledge-base' | 'sign-in' | 'audit' | 'object-storage';
  secret?: boolean;
  /** Applied on save; the message is shown against the field. */
  validate?(value: string): string | null;
  /**
   * True when a running server cannot pick the new value up. Everything the
   * KB remote needs is read per-operation and applies at once; anything that
   * was copied into a service at construction is not.
   */
  restartToApply?: boolean;
  /**
   * A blank field on save CLEARS the stored value, putting the default back.
   * The rule everywhere else is that blank means "leave it alone" — a stray
   * Enter must not unconfigure a repository — and that stays the rule; this
   * is for a setting whose readers already treat "unset" as its default, so
   * clearing it is the one way back to that default and never a loss.
   */
  blankMeansDefault?: boolean;
  /**
   * A save may REMOVE the stored value by naming the setting with `null`.
   * Not a blank: a blank still leaves the value alone, so a stray Enter or a
   * secret field left empty never unconfigures anything. `null` is a request
   * nobody sends by accident — the single sign-on card's Remove control.
   */
  removable?: boolean;
  /**
   * What an UNSET setting already means to the code that reads it — the
   * layout's defaults, the pointer consent's "on unless turned off".
   *
   * Only `restartToApply` settings need it, and only for one question: saving
   * a value the deployment is ALREADY running on changes nothing, so it owes
   * no restart. Without it, ticking a box that was ticked all along, or typing
   * `AGENTS.md` into a field that was showing `AGENTS.md`, tells the admin to
   * restart for a change that never happened.
   */
  unsetMeans?: string;
  /**
   * Written by the deployment itself, at the end of a flow that PROVED the
   * value, and never taken from a save. What a GitHub App was given when it
   * was registered, and which installation of it the admin was shown to
   * hold, are facts somebody established; accepted from a form they would
   * be claims, and the claim "installation 42 is mine" is one that reaches
   * another organisation's repositories. A save that names one is refused,
   * the setup screen is not told about it, and its value is read like any
   * other's (the environment first), so an operator can still pin it.
   */
  internal?: boolean;
}

/**
 * The one rule for what a KB remote may look like, shared by the setting below
 * and the connection test — which must apply it BEFORE handing the value to
 * git. An unvalidated string reaching `git ls-remote` is argument injection:
 * `--upload-pack=…` runs a command of the caller's choosing, and git's `ext::`
 * transport is a shell escape by design.
 */
export const validateHttpsRemote = (value: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return 'Enter a full URL, e.g. https://github.com/acme/knowledge-base.git';
  }
  if (parsed.protocol !== 'https:') return 'The URL must start with https://';
  // Userinfo would ride into git's argv on every call, visible in process
  // listings — the KB startup refuses such a URL, so saving one only defers the
  // failure to the next boot.
  if (parsed.username || parsed.password) {
    return 'Remove the username and token from the URL — enter the token in its own field.';
  }
  return null;
};

/**
 * The core catalogue. Order is the order the setup screen renders them in.
 */
/**
 * What the `retireMergedBranches` value in effect means: on, unless it says
 * off. The page saves only `true` or `false`; the environment variable is
 * typed by a person, so `0`, `off` and `no` (any case) mean off too, and
 * anything else — unset included — leaves the cleanup on.
 */
export function retireMergedBranchesOn(raw: string): boolean {
  return !/^(false|0|off|no)$/i.test(raw.trim());
}

/**
 * The `toolReadOnlyOverrides` setting read as a map, or null when it is not
 * one: a JSON object whose keys are tool names (MCP's name grammar) and whose
 * values are booleans. Blank is no override at all.
 */
export function parseToolReadOnlyOverrides(raw: string): Record<string, boolean> | null {
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const entries = Object.entries(parsed as Record<string, unknown>);
  for (const [name, value] of entries) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(name) || typeof value !== 'boolean') return null;
  }
  // Built with `fromEntries`, which defines own properties: assigning into a
  // plain object would send a valid name like `__proto__` to its prototype.
  return Object.fromEntries(entries) as Record<string, boolean>;
}

/** A lower-case DNS name: dot-separated labels of letters, digits and inner hyphens. */
const EMAIL_DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

export const CORE_SETTINGS: SettingDef[] = [
  {
    /**
     * Which way the deployment is given its repository (see
     * `RepositorySource`). Unset on a deployment configured before there was
     * a choice, which is read as `token` when it has an address or a token,
     * and as nothing chosen when it has neither.
     *
     * Restart-to-apply on a deployment that is running: its working copies
     * were cloned from the repository it had, and they are brought into line
     * with another one by the startup phase, at a moment when nobody is
     * using them. The save that completes first-run setup runs that phase
     * itself, and owes no restart.
     */
    // FORMER (`repository-source.ts`): read once, at the start that makes the
    // first repository's row, and then cleared. Nobody sees or saves it.
    key: 'gitMode',
    envVar: 'GIT_MODE',
    section: 'knowledge-base',
    internal: true,
    validate: (v) => (isGitMode(v) ? null : `Choose one of: ${GIT_MODES.join(', ')}.`),
  },
  {
    // FORMER, as `gitMode`.
    key: 'kbRepoUrl',
    envVar: 'KB_REPO_URL',
    section: 'knowledge-base',
    internal: true,
    validate: validateHttpsRemote,
  },
  {
    // FORMER, as `gitMode`.
    key: 'gitToken',
    envVar: 'GIT_TOKEN',
    section: 'knowledge-base',
    internal: true,
    secret: true,
    validate: (v) => (v.trim() ? null : 'A token is required to read and write the repository.'),
  },
  {
    // FORMER, as `gitMode`.
    key: 'gitUsername',
    envVar: 'GIT_USERNAME',
    section: 'knowledge-base',
    internal: true,
    // Interpolated into the credential-helper shell snippet, so anything that
    // is not a plain token is rejected rather than escaped.
    validate: (v) =>
      /^[A-Za-z0-9._-]+$/.test(v) ? null : 'Use only letters, digits, dot, underscore or hyphen.',
  },

  /**
   * A repository on GitHub, reached through a GitHub App (see
   * `modules/github-app/`).
   *
   * THE REPOSITORY is the admin's to choose, among those the installation
   * reaches, and is saved like any setting: a name the installation does not
   * reach fails the connection check, since the only token presented to
   * GitHub is the installation's.
   *
   * EVERYTHING ELSE is internal: the app's identity and keys, as GitHub
   * issued them when the app was registered, and the installation, as
   * GitHub confirmed the admin holds it. Each has a variable, so whoever
   * operates the deployment can supply an app they registered themselves,
   * and a host serving many deployments can supply one app for all of them.
   */
  {
    // The repository a deployment was pointed at through the GitHub App, before
    // repositories had rows: read once into the first repository's row
    // (`repository-source.ts`), then cleared.
    key: 'githubRepository',
    envVar: 'GITHUB_APP_REPOSITORY',
    section: 'knowledge-base',
    internal: true,
    validate: (v) =>
      /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/.test(v) && !v.endsWith('.git')
        ? null
        : 'Name the repository as owner/name.',
  },
  { key: 'githubAppId', envVar: 'GITHUB_APP_ID', section: 'knowledge-base', internal: true, validate: (v) => (/^\d+$/.test(v) ? null : 'The app id is a number.') },
  { key: 'githubAppSlug', envVar: 'GITHUB_APP_SLUG', section: 'knowledge-base', internal: true, validate: (v) => (/^[A-Za-z0-9-]+$/.test(v) ? null : 'The app slug is letters, digits and hyphens.') },
  { key: 'githubAppPrivateKey', envVar: 'GITHUB_APP_PRIVATE_KEY', section: 'knowledge-base', internal: true, secret: true },
  { key: 'githubAppClientId', envVar: 'GITHUB_APP_CLIENT_ID', section: 'knowledge-base', internal: true },
  { key: 'githubAppClientSecret', envVar: 'GITHUB_APP_CLIENT_SECRET', section: 'knowledge-base', internal: true, secret: true },
  {
    /**
     * Put in front of the state every round trip to GitHub carries, by a
     * host that serves several deployments behind ONE app: GitHub sends the
     * browser back to the one address registered for the app, and the host
     * reads this to know which deployment to hand it to. Never stored.
     */
    key: 'githubAppStateTag',
    envVar: 'GITHUB_APP_STATE_TAG',
    section: 'knowledge-base',
    internal: true,
    validate: (v) => (/^[a-z0-9-]{1,63}$/.test(v) ? null : 'Lowercase letters, digits and hyphens.'),
  },
  { key: 'githubInstallationId', envVar: 'GITHUB_APP_INSTALLATION_ID', section: 'knowledge-base', internal: true, validate: (v) => (/^\d+$/.test(v) ? null : 'The installation id is a number.') },
  /** Whose account the installation is on, as GitHub names it: shown, never trusted. */
  { key: 'githubInstallationAccount', section: 'knowledge-base', internal: true },
  /**
   * The repositories the person who connected the installation could PUSH
   * to with their own GitHub account, one `owner/name` a line, as GitHub
   * listed them when they connected. The deployment may be pointed at one
   * of these and at nothing else the installation reaches.
   */
  { key: 'githubRepositoriesPermitted', section: 'knowledge-base', internal: true },
  {
    key: 'kbDirName',
    envVar: 'KB_DIR_NAME',
    section: 'knowledge-base',
    // Joined with workspace paths, so a separator or `..` would let it escape
    // the workspace directory — and a control character would be PREFIXED onto
    // every path, where a line break is a separator to git's `cat-file
    // --batch` and would make the normaliser emit a path it refuses from a
    // caller (see `hasControlCharacter`).
    validate: (v) =>
      v && v !== '.' && v !== '..' && !v.includes('/') && !v.includes('\\')
        ? hasControlCharacter(v)
          ? 'Use a single folder name — no line breaks or other invisible characters.'
          : null
        : 'Use a single folder name — no slashes.',
    // Copied into a dozen services when they are constructed. A running server
    // keeps the name it started with.
    restartToApply: true,
  },

  /**
   * The KB layout: the three root folders a deployment may rename so hexis can
   * read a repository laid out by someone else (`skills/` and `plugins/` in
   * lowercase, say). The agent guide's name is not among them any more: the
   * guide is served by the platform as `AGENTS.md` everywhere, and a name a
   * deployment saved for the written guide is ignored.
   * Restart-to-apply like the branch model — the names are applied once at boot
   * through `configureKbLayout` and served to the browser once by
   * `/api/config`. Each has a default, so an unset field means the default, not
   * an unconfigured deployment. Checked as a TRIO in `save`: the three must
   * differ, and one field alone cannot see the other three.
   *
   * NO `envVar`, on any of the three. Layout is deployment configuration that is
   * entered once in the app; the three that used to be environment-driven are
   * imported into their saved setting on the first boot after the upgrade
   * ({@link DeploymentSettingsService.importLegacyLayoutEnv}) so nothing
   * silently reverts to the defaults.
   */
  {
    key: 'knowledgeBaseDir',
    section: 'knowledge-base',
    validate: validateKbRootName,
    restartToApply: true,
    unsetMeans: DEFAULT_KB_LAYOUT.knowledgeBaseDir,
  },
  {
    key: 'skillsDir',
    section: 'knowledge-base',
    validate: validateKbRootName,
    restartToApply: true,
    unsetMeans: DEFAULT_KB_LAYOUT.skillsDir,
  },
  {
    key: 'pluginsDir',
    section: 'knowledge-base',
    validate: validateKbRootName,
    restartToApply: true,
    unsetMeans: DEFAULT_KB_LAYOUT.pluginsDir,
  },


  /**
   * The default branch: the one people read, and the only protected one
   * (D43, D124). Restart-to-apply and could not be otherwise: the backend
   * hands it to services at construction, and the browser is served it once
   * at boot — a live swap would leave half the app on the old branch and
   * half on the new one.
   */
  {
    // FORMER (`repository-source.ts`): read once into the first repository's
    // row, whose default branch is the truth from then on.
    key: 'defaultBranch',
    envVar: 'DEFAULT_BRANCH',
    section: 'knowledge-base',
    internal: true,
    validate: (v) => (v.includes(',') ? 'One branch name, not a list.' : null),
  },

  {
    /**
     * Whether the server removes, on its own, the branches merged change
     * requests left behind (`VersionControlService.retireLeftoverMergedBranches`).
     * On unless set to `false`; a blanked field puts the default back. Read
     * at every round, so it applies without a restart. It covers that cleanup
     * only: the removal of a branch when its change request is merged does
     * not ask it.
     */
    key: 'retireMergedBranches',
    envVar: 'RETIRE_MERGED_BRANCHES',
    section: 'knowledge-base',
    blankMeansDefault: true,
    unsetMeans: 'true',
    validate: (v) => (v === 'true' || v === 'false' ? null : 'Either true or false.'),
  },

  {
    /**
     * The credential a git host's webhook or a pipeline presents to
     * `POST /api/sync` (see `modules/kb-sync/`). Deployment-level on purpose:
     * a person's connection key would stop the pipeline the day they leave.
     * Optional — without it the endpoint only admits an admin's own session.
     * Read per request, so it applies without a restart.
     */
    key: 'kbSyncSecret',
    envVar: 'KB_SYNC_SECRET',
    section: 'knowledge-base',
    secret: true,
    // The same floor `sync-auth.ts` enforces at request time (which is what
    // covers a secret set through the environment); this one just says so
    // before the save.
    validate: (v) =>
      v.trim().length >= 16 ? null : 'Use at least 16 characters — a random string is best.',
  },

  /**
   * Single sign-on. Applies without a restart: the OIDC provider is mounted
   * once at boot but reads these on every probe and sign-in, advertising
   * itself only while issuer, client id and secret are all set. The three
   * are `removable`: removing them is how an admin takes the provider away.
   */
  {
    key: 'oidcIssuerUrl',
    envVar: 'OIDC_ISSUER_URL',
    section: 'sign-in',
    removable: true,
    validate: (v) => {
      try {
        return new URL(v).protocol === 'https:' ? null : 'The issuer URL must start with https://';
      } catch {
        return 'Enter the issuer URL, e.g. https://login.microsoftonline.com/<tenant>/v2.0';
      }
    },
  },
  {
    key: 'oidcClientId',
    envVar: 'OIDC_CLIENT_ID',
    section: 'sign-in',
    removable: true,
  },
  {
    key: 'oidcClientSecret',
    envVar: 'OIDC_CLIENT_SECRET',
    section: 'sign-in',
    secret: true,
    removable: true,
  },
  {
    key: 'oidcScopes',
    envVar: 'OIDC_SCOPES',
    section: 'sign-in',
  },
  {
    key: 'oidcProviderLabel',
    envVar: 'OIDC_PROVIDER_LABEL',
    section: 'sign-in',
  },
  {
    // Belongs with SSO because SSO is what makes it load-bearing: sign-in
    // auto-provisions, so against a multi-tenant issuer this list is the only
    // thing between "has an account somewhere" and "has an account here".
    // Read at every check (see `resolveAllowedEmailDomains`), so it applies
    // without a restart, like the provider settings it guards. A blank is
    // its default, no guard: erasing the field clears the list.
    key: 'allowedEmailDomains',
    envVar: 'ALLOWED_EMAIL_DOMAINS',
    section: 'sign-in',
    blankMeansDefault: true,
    // Judged by the parser the check reads it with, so a saved value that
    // names no domain cannot pass for a guard while the check reads none.
    validate: (v) => {
      const domains = parseEmailDomainList(v);
      if (domains.length === 0) return 'Name at least one domain, or leave the field empty to allow every domain.';
      const bad = domains.find((d) => !EMAIL_DOMAIN.test(d));
      return bad ? `"${bad}" is not a domain.` : null;
    },
  },

  {
    /**
     * How long the Audit log keeps an agent's events: a number of days, or
     * — blank, zero, negative — forever. Read at every prune, so it applies
     * without a restart. The window's one rule (`parseRetentionWindow`, in
     * platform-shared) is applied here on save, by the audit service on every
     * read and by the Deployment page to say what is in force, so the
     * environment variable is held to exactly what the Deployment page is. A blanked
     * field clears the stored value, which is how "forever" is chosen back.
     */
    key: 'auditRetentionDays',
    envVar: 'AUDIT_RETENTION_DAYS',
    section: 'audit',
    blankMeansDefault: true,
    validate: (v) =>
      parseRetentionWindow(v) === null ? 'Enter a whole number of days, or 0 to keep events forever.' : null,
  },

  {
    /**
     * How long earlier versions and deleted files of spaces kept in the
     * database stay: a number of days, a year when unset, zero or less for
     * ever (D95). Read at every sweep. Set by the environment variable: the
     * setup screen has no field for it yet, so it is not taken from a save.
     */
    key: 'versionRetentionDays',
    envVar: 'VERSION_RETENTION_DAYS',
    section: 'audit',
    internal: true,
    blankMeansDefault: true,
    validate: (v) => (parseRetentionWindow(v) === null ? 'Enter a whole number of days, or 0 to keep versions for ever.' : null),
  },

  {
    /**
     * The read-only hints an admin set on the Tools page, overriding a
     * platform tool's or a code-mode meta-tool's built-in one: a JSON map from
     * tool name to `true`/`false`. Written by the Tools page's admin route
     * alone (see `modules/tool-registry/read-only-hints.ts`), which also judges
     * the NAMES against the catalog; here only the shape is. Internal: not a
     * field of the setup screen. A blank clears it, which is every tool back
     * on its built-in value.
     */
    key: 'toolReadOnlyOverrides',
    section: 'knowledge-base',
    internal: true,
    blankMeansDefault: true,
    validate: (v) => (parseToolReadOnlyOverrides(v) === null ? 'A map from tool name to true or false.' : null),
  },

  {
    /**
     * What an admin tells every connected agent about this deployment: the
     * text sent after the platform's own header at the start of each session
     * (`modules/agent-instructions`). It belongs to the deployment and to no
     * space, so it is kept here (D17). Written by the admin route of that
     * module alone. A blank clears it. The composer cuts what it sends at
     * its own cap; this bound only keeps a row from holding a whole file
     * someone pasted by mistake.
     */
    key: 'agentDescription',
    section: 'knowledge-base',
    internal: true,
    blankMeansDefault: true,
    validate: (v) => (v.length > 100_000 ? 'The description is too long.' : null),
  },
  {
    /**
     * Set once, at the first start on a version that keeps the description
     * above in the database: a deployment that had written it into
     * `mcp-description.md` at the root of its repository has that text copied
     * then, and never again, so a description cleared later stays cleared.
     */
    key: 'agentDescriptionImported',
    section: 'knowledge-base',
    internal: true,
  },
  {
    /**
     * Set once a deployment older than spaces has been given the spaces of
     * the folders it had (`SpacesService.seedFirstSpaces`), or was found to
     * have none of them: they are made once, and a deployment whose every
     * space was removed since is not given them again.
     */
    key: 'firstSpacesSeeded',
    section: 'knowledge-base',
    internal: true,
  },

  {
    /**
     * Which starter pack the first admin chose for a new knowledge base — a
     * pack's id, or `none` for "I'll start from scratch" — written once, by
     * the deployment, when the choice landed (see
     * `modules/onboarding/starter-pack.service.ts`). Its presence is what
     * retires the "What does your team do?" card for good; its value is what
     * the first-page prompt and the agent's first-run note follow. Internal:
     * a fact about what happened, not something the setup screen offers.
     */
    key: 'starterPack',
    section: 'knowledge-base',
    internal: true,
    validate: (v) => (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v) ? null : 'A starter pack id is lowercase letters, digits and hyphens.'),
  },
  {
    /**
     * The claim an admin holds while their starter-pack choice is being
     * written: `<user id> <epoch ms>`, inserted only if absent so two replicas
     * cannot both write, and released once the choice is recorded. A claim
     * nobody released in time is a process that died mid-write and is taken
     * over (see `starter-pack.service.ts`). Internal, like the choice.
     */
    key: 'starterPackClaim',
    section: 'knowledge-base',
    internal: true,
    validate: (v) => (/^\S+ \d+$/.test(v) ? null : 'A claim is a user id and a time.'),
  },
  {
    /**
     * Where the deployment's groups come from: `manual` (admins make them in
     * the app) or `directory` (the directory sync writes them). Absent means
     * `manual`. Written by the roles and groups store in the same transaction
     * as the groups it goes with (`modules/roles-groups`), and read there, so
     * it is declared here only to be a known setting.
     */
    key: 'groupsSource',
    section: 'sign-in',
    internal: true,
    validate: (v) => (v === 'manual' || v === 'directory' ? null : 'Groups come from "manual" or "directory".'),
  },

  // The deployment's object storage (D15, D23): a bucket of any service that
  // speaks S3, where files that are not text are kept. The bucket's name is
  // what turns it on. Read each time a file is saved or read, so a save here
  // applies without a restart, on every server-worker.
  {
    key: 'objectStorageBucket',
    envVar: 'S3_BUCKET',
    section: 'object-storage',
    removable: true,
    validate: (v) => (/^[A-Za-z0-9][A-Za-z0-9._-]{1,254}$/.test(v) ? null : 'Enter the name of the bucket, without a scheme or a path.'),
  },
  {
    key: 'objectStorageEndpoint',
    envVar: 'S3_ENDPOINT',
    section: 'object-storage',
    blankMeansDefault: true,
    validate: (v) => {
      try {
        const url = new URL(v);
        return url.protocol === 'https:' || url.protocol === 'http:' ? null : 'The address must start with https:// or http://';
      } catch {
        return 'Enter the address of the service, e.g. https://s3.example.com';
      }
    },
  },
  { key: 'objectStorageRegion', envVar: 'S3_REGION', section: 'object-storage', blankMeansDefault: true },
  { key: 'objectStorageAccessKeyId', envVar: 'S3_ACCESS_KEY_ID', section: 'object-storage', removable: true },
  { key: 'objectStorageSecretAccessKey', envVar: 'S3_SECRET_ACCESS_KEY', section: 'object-storage', secret: true, removable: true },
  {
    key: 'objectStoragePathStyle',
    envVar: 'S3_FORCE_PATH_STYLE',
    section: 'object-storage',
    blankMeansDefault: true,
    validate: (v) => (v === 'true' || v === 'false' ? null : 'Enter true or false, or leave it empty.'),
  },
  {
    key: 'objectStoragePrefix',
    envVar: 'S3_PREFIX',
    section: 'object-storage',
    blankMeansDefault: true,
    validate: (v) => (/^[A-Za-z0-9._/-]+$/.test(v) ? null : 'Letters, digits, dots, hyphens, underscores and slashes only.'),
  },
  { key: 'objectStorageMinFileMb', envVar: 'S3_MIN_FILE_MB', section: 'object-storage', blankMeansDefault: true, validate: megabytesProblem },
  {
    key: 'objectStorageMaxFileMb',
    envVar: 'S3_MAX_FILE_MB',
    section: 'object-storage',
    blankMeansDefault: true,
    validate: (v) => megabytesProblem(v) ?? (Number(v) > 0 ? null : 'Enter a size above zero.'),
  },
];

/** The object storage's settings as the variables they are also read from, for `s3ConfigFromEnv` and `storedFileSizesFromEnv`. */
export function objectStorageEnv(resolve: (key: string) => string): Record<string, string> {
  return {
    S3_BUCKET: resolve('objectStorageBucket'),
    S3_ENDPOINT: resolve('objectStorageEndpoint'),
    S3_REGION: resolve('objectStorageRegion'),
    S3_ACCESS_KEY_ID: resolve('objectStorageAccessKeyId'),
    S3_SECRET_ACCESS_KEY: resolve('objectStorageSecretAccessKey'),
    S3_FORCE_PATH_STYLE: resolve('objectStoragePathStyle'),
    S3_PREFIX: resolve('objectStoragePrefix'),
    S3_MIN_FILE_MB: resolve('objectStorageMinFileMb'),
    S3_MAX_FILE_MB: resolve('objectStorageMaxFileMb'),
  };
}

/**
 * The environment variables the KB layout USED to be read from, and the
 * settings they now live in. Referenced only by
 * {@link DeploymentSettingsService.importLegacyLayoutEnv} — nothing else may
 * read them, or they would be back to being a second source of truth. The
 * guide's file name is deliberately absent: it never had a variable, so there
 * is nothing to import.
 */
export const LEGACY_LAYOUT_ENV_VARS: Readonly<Record<string, string>> = Object.freeze({
  knowledgeBaseDir: 'KB_KNOWLEDGE_BASE_DIR',
  skillsDir: 'KB_SKILLS_DIR',
  pluginsDir: 'KB_PLUGINS_DIR',
});

/**
 * Whether the single sign-on configuration in effect is known to work:
 * `verified` (the provider accepted its credentials, or someone signed in with
 * it), `unverified` (configured, never proven — sign in once to confirm), or
 * `not-configured` (no issuer, application id and secret to prove), or
 * `unrecordable` (configured, but SECRETS_ENC_KEY is unset — see
 * {@link DeploymentSettingsService.oidcVerification}).
 */
export type OidcVerificationState = 'verified' | 'unverified' | 'not-configured' | 'unrecordable';

/** What a record can say about one set of values. */
export type OidcRecordState = 'verified' | 'unverified';

/** The three values a verification is about. Scopes, label and domains are not among them. */
export interface OidcCredentials {
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
}

/**
 * The rows holding verification records: ONE PER SET OF VALUES, keyed
 * `oidcVerification:<fingerprint>`. Not settings — nobody types them — so they
 * have no catalogue entry, are never described or loaded, and `prune` leaves
 * them be.
 *
 * A row per fingerprint rather than one shared row is what makes concurrent
 * writers safe without a lock: a sign-in finishing through a provider built
 * from OLD values records those old values under their own key, and can never
 * overwrite what a save (or another replica) recorded about the new ones.
 */
const OIDC_VERIFICATION_PREFIX = 'oidcVerification:';

/** Where a resolved value came from, which is what the UI renders as its status. */
export type SettingSource = 'env' | 'stored' | 'unset';

export interface ResolvedSetting {
  key: string;
  /** Omitted for a setting no environment variable can override. */
  envVar?: string;
  section: SettingDef['section'];
  source: SettingSource;
  /** Omitted entirely for secrets — `configured` is all a client ever learns. */
  value?: string;
  configured: boolean;
  secret: boolean;
  restartToApply: boolean;
  /** A blank on save puts the default back; for every other setting a blank is left alone. */
  blankMeansDefault: boolean;
}

/**
 * Deployment settings, resolved ENVIRONMENT-FIRST.
 *
 * The precedence is the whole design. A stored row is a FALLBACK for a variable
 * nobody set, never an override of one they did — so:
 *
 *  - an existing deployment adopts this table with no behaviour change at all;
 *  - a value typed once into a browser cannot quietly outrank the
 *    infrastructure config that is under review in someone's repo;
 *  - and "why is it not using my env var" never becomes a question, because
 *    the answer is always "it is".
 *
 * ONE EXCEPTION, and it is a setting-by-setting one rather than a hole in the
 * rule: a definition with no {@link SettingDef.envVar} has no variable to be
 * outranked by. That is the knowledge-base layout — the three root folders and
 * the agent guide's file name — which is deployment configuration entered once
 * in the app. The three variables it used to read are imported into their saved
 * settings on the first boot after the upgrade ({@link
 * DeploymentSettingsService.importLegacyLayoutEnv}) and ignored after that.
 *
 * Values are cached in memory after {@link load}. Reads happen on every clone
 * and every git call, and a database round-trip there would be a tax on the
 * hot path for data that changes about twice in a deployment's life.
 *
 * WHICH MAKES THE CACHE PER SERVER-WORKER: each worker of a deployment holds
 * its own copy of the rows. So every write here is told to the others
 * through the deployment's signal ({@link SETTINGS_CHANGED}), and each reads
 * the rows again and tells whoever applies a setting to the running graph
 * ({@link DeploymentSettingsService.onReloaded}). A save is in effect on the
 * worker that served it when it returns, and on the others a moment later.
 * A process outside that signal (the outgoing container of a redeploy, for
 * the seconds the two overlap) keeps what it read until it stops.
 */

/** A stored setting was written on some server-worker; the others read the rows again. Carries nothing: the rows are the message. */
export const SETTINGS_CHANGED: SignalTopic<null> = { name: 'deployment-settings-changed' };

/**
 * One worker's copy of the stored rows, telling its owner of every change
 * the worker itself makes to it (a save, a removal), and of none made while
 * it is being filled from the database.
 */
class StoredRows extends Map<string, string> {
  private filled = false;

  constructor(
    private readonly changed: () => void,
    rows?: Iterable<readonly [string, string]>,
  ) {
    // `Map` fills itself through `set`, before `filled` is set: those do not count.
    super(rows);
    this.filled = true;
  }

  override set(key: string, value: string): this {
    if (this.filled) this.changed();
    return super.set(key, value);
  }

  override delete(key: string): boolean {
    if (this.filled) this.changed();
    return super.delete(key);
  }
}

export class DeploymentSettingsService {
  // eslint-disable-next-line bevel/no-worker-local-state -- the setting definitions the graph was built with: code, the same on every worker
  private readonly defs = new Map<string, SettingDef>();
  /**
   * Counts this worker's own changes to its copy. A re-read of the rows that
   * was under way when one was made may have read from before it, and is
   * made again instead of being put in the copy's place (see
   * `reread`).
   */
  private ownChanges = 0;
  /** Counts the times every row was read again and put in the copy's place (see `reload`). */
  private rereads = 0;
  private readonly noteOwnChange = (): void => void this.ownChanges++;
  private stored = new StoredRows(this.noteOwnChange);
  private readonly crypto: TokenCrypto | null;

  /**
   * The environment the env-first layer reads. The process's own for a
   * single-tenant deployment; a host serving several knowledge bases hands
   * each graph one built from its tenant record, so a variable set on the
   * host process can never leak into every tenant, and a record's values
   * behave exactly as environment-pinned ones do (they win over the setup
   * screen and the screen shows them as such).
   */
  private readonly env: NodeJS.ProcessEnv;

  /** The deployment's signal: a save on one server-worker is told to the others, which read the rows again. */
  private readonly signal: ISignal | undefined;
  /** This worker's copy of the rows, as a copy that follows the others' saves (`ISignal.follow`). */
  private readonly followed: Followed | undefined;
  /** The handle the rows are read through. */
  private readonly readThrough: Database;
  // eslint-disable-next-line bevel/no-worker-local-state -- callbacks of this worker's own graph, run when its copy was read again
  private readonly reloadListeners = new Set<() => void>();

  constructor(
    private readonly db: Database,
    private readonly secretsEncKey: string,
    defs: SettingDef[] = CORE_SETTINGS,
    options: {
      env?: NodeJS.ProcessEnv;
      /**
       * The deployment's signal (`contracts/state`). With several
       * server-workers each holds its own copy of the stored rows; with the
       * signal, a write through one makes the others read them again, so a
       * setting saved on the Deployment page is in effect on every worker
       * and not only on the one that served the save. Absent (a suite, a
       * single worker), a write stays in this object.
       */
      signal?: ISignal;
      /**
       * The handle the rows are READ through, when it is not `db`: the state
       * services' own, whose statements have a time limit. A re-read after
       * another worker's save then fails within that limit when the database
       * does not answer, and is made again, instead of waiting for as long
       * as the database says nothing.
       */
      readThrough?: Database;
    } = {},
  ) {
    this.env = options.env ?? process.env;
    this.signal = options.signal;
    this.readThrough = options.readThrough ?? db;
    for (const def of defs) this.defs.set(def.key, def);
    // No key configured means secrets cannot be stored — surfaced when someone
    // tries, rather than pretended away by writing plaintext.
    this.crypto = secretsEncKey ? new TokenCrypto(secretsEncKey) : null;
    // Read again when another worker saved, when a save may have been missed,
    // and again until it can be when a read failed: all of that is what
    // following is. (The worker that wrote has the value already.)
    this.followed = this.signal?.follow(SETTINGS_CHANGED, () => this.reread());
  }

  /**
   * Be told after this server-worker has read the stored rows again. For
   * whoever applied a setting to the running graph when it was saved here
   * (the branch model, the folder names), or keeps something made from the
   * rows: the same must happen on the workers that did not serve the save.
   */
  onReloaded(listener: () => void): () => void {
    this.reloadListeners.add(listener);
    return () => this.reloadListeners.delete(listener);
  }

  /** Tell the other server-workers that a stored row changed. */
  private announceChange(): void {
    this.signal?.publish(SETTINGS_CHANGED, null);
  }

  /** Read the rows into this worker's copy, then tell the listeners. One at a time: only ever run by {@link followed}, or by `load` without one. */
  private async reread(): Promise<void> {
    for (;;) {
      // Read, and put in the copy's place only if this worker changed nothing
      // meanwhile. A save of its own that finished during the read is in the
      // copy already and may be missing from what was read (the read can be
      // from before it): the rows are read again, so what replaces the copy
      // is never older than the worker's own last save.
      const changesWhenAsked = this.ownChanges;
      const rows = await this.readRows();
      if (this.ownChanges !== changesWhenAsked) continue;
      this.stored = new StoredRows(this.noteOwnChange, rows);
      this.rereads++;
      break;
    }
    for (const listener of [...this.reloadListeners]) {
      try {
        listener();
      } catch (err) {
        log.error('a deployment-settings reload listener failed:', { err });
      }
    }
  }

  get definitions(): SettingDef[] {
    return [...this.defs.values()];
  }

  /**
   * Read every stored row into memory. Call once, before services are built.
   * Through the same door as every later read, so the first read and one
   * that another worker's save starts in the same moment are never two reads
   * at once, of which the older could be answered last.
   */
  async load(): Promise<void> {
    await (this.followed ? this.followed.read() : this.reread());
  }

  /** The stored rows as the database has them now, decrypted. */
  private async readRows(): Promise<Map<string, string>> {
    const rows = await this.readThrough.select().from(deploymentSettings);
    const next = new Map<string, string>();
    for (const row of rows) {
      if (!this.defs.has(row.key)) continue; // a setting this build no longer has
      if (row.encrypted) {
        if (!this.crypto) {
          log.warn(`"${row.key}" is stored encrypted but SECRETS_ENC_KEY is unset — ignoring it.`);
          continue;
        }
        try {
          next.set(row.key, this.crypto.decrypt(row.value));
        } catch {
          // A rotated or mistyped key. Loud, and skipped rather than fatal:
          // one unreadable setting must not stop the server from booting into
          // the screen where it can be fixed.
          log.error(`could not decrypt "${row.key}" — is SECRETS_ENC_KEY correct?`);
        }
        continue;
      }
      next.set(row.key, row.value);
    }
    return next;
  }

  /**
   * The value in effect: the environment variable if set, else the stored row,
   * else empty. Trimmed, because both sources arrive from a human.
   */
  resolve(key: string): string {
    const def = this.defs.get(key);
    if (!def) return '';
    const fromEnv = def.envVar ? (this.env[def.envVar] ?? '').trim() : '';
    if (fromEnv) return fromEnv;
    return (this.stored.get(key) ?? '').trim();
  }

  /**
   * The KB layout in effect: each root from the environment, else the stored
   * row, else its default. The composition root applies this once at boot.
   */
  resolveKbLayout(): Required<KbLayout> {
    return {
      knowledgeBaseDir: this.resolve('knowledgeBaseDir') || DEFAULT_KB_LAYOUT.knowledgeBaseDir,
      skillsDir: this.resolve('skillsDir') || DEFAULT_KB_LAYOUT.skillsDir,
      pluginsDir: this.resolve('pluginsDir') || DEFAULT_KB_LAYOUT.pluginsDir,
      agentsFile: DEFAULT_KB_LAYOUT.agentsFile,
    };
  }

  /**
   * Import the retired layout environment variables into their saved settings,
   * ONCE, on a deployment that still sets them.
   *
   * The three roots were environment-first until this release. Simply dropping
   * the variables would put such a deployment back on `KnowledgeBase/`,
   * `Skills/` and `Plugins/` at its next boot — against a repository laid out
   * under other names, which is a knowledge base that scaffolds three empty
   * folders and imports nothing. So on the first boot after the upgrade each
   * still-set variable's value becomes the saved setting, and the log says the
   * variable can be removed.
   *
   * Only where nothing is saved. A saved value is the admin's own answer,
   * entered in the app, and it wins — with a warning, because a variable that
   * no longer does anything is exactly the kind of thing someone later reads
   * as the reason for a name. Equal values say nothing: there is nothing to
   * tell anyone about.
   *
   * Called before `configureKbLayout`, so the boot that imports also RUNS on
   * the imported names rather than on the defaults.
   */
  async importLegacyLayoutEnv(): Promise<void> {
    for (const [key, envVar] of Object.entries(LEGACY_LAYOUT_ENV_VARS)) {
      const fromEnv = (this.env[envVar] ?? '').trim();
      if (!fromEnv) continue;
      const saved = (this.stored.get(key) ?? '').trim();
      if (saved) {
        if (saved !== fromEnv) {
          log.warn(
            `${envVar} is ignored — the saved setting ("${saved}") wins. Remove the variable.`,
          );
        }
        continue;
      }
      // Validated like any save: a variable holding something no folder may be
      // called is a misconfiguration, and importing it would move the failure
      // to the first write into a folder nobody can name.
      const problem = validateKbRootName(fromEnv);
      if (problem) {
        log.warn(`${envVar} ("${fromEnv}") is not a usable folder name (${problem}) — not imported.`);
        continue;
      }
      await this.db
        .insert(deploymentSettings)
        .values({ key, value: fromEnv, encrypted: false, updatedBy: null })
        .onConflictDoUpdate({
          target: deploymentSettings.key,
          set: { value: fromEnv, encrypted: false, updatedBy: null, updatedAt: new Date() },
        });
      this.stored.set(key, fromEnv);
      log.info(`Imported ${envVar} ("${fromEnv}") into the saved setting — the variable can be removed.`);
    }
  }

  /** Where {@link resolve} got its answer — what the setup screen labels the field with. */
  sourceOf(key: string): SettingSource {
    const def = this.defs.get(key);
    if (!def) return 'unset';
    // A setting with no variable can never read `env`, whatever the process
    // environment happens to hold — which is what makes the layout fields
    // editable in the app on a deployment that still sets the old variables.
    if (def.envVar && (this.env[def.envVar] ?? '').trim()) return 'env';
    return (this.stored.get(key) ?? '').trim() ? 'stored' : 'unset';
  }

  /**
   * Every setting's status, for the setup screen. A secret's VALUE is never
   * included — the screen shows whether one is configured and offers to
   * replace it, which is all anyone needs to finish setup.
   */
  describe(): ResolvedSetting[] {
    return this.definitions.filter((def) => !def.internal).map((def) => {
      const source = this.sourceOf(def.key);
      const base = {
        key: def.key,
        ...(def.envVar ? { envVar: def.envVar } : {}),
        section: def.section,
        source,
        configured: source !== 'unset',
        secret: def.secret === true,
        restartToApply: def.restartToApply === true,
        blankMeansDefault: def.blankMeansDefault === true,
      };
      return def.secret ? base : { ...base, value: this.resolve(def.key) };
    });
  }

  /**
   * Validate and persist. Rejects the whole batch if any field fails, so a
   * half-applied configuration is never written — a KB URL saved without the
   * token that reads it is a deployment that fails at first clone. A valid
   * batch is written in one transaction, so a database failure part-way
   * through writes none of it either.
   *
   * A setting whose environment variable is set is REFUSED rather than silently
   * stored, because storing it would write a row that can never take effect and
   * leave the screen implying otherwise.
   *
   * `restartRequired` is this service's view: some restart-to-apply setting
   * changed. It cannot know what the caller then applies to the running
   * process, so `restartKeys` names the settings behind it — the setup route
   * leaves out the folder names and the branch model when the save that
   * completes setup has just applied them, and reports only what remains.
   */
  async save(
    entries: SettingsBatch,
    updatedBy: string | null,
    /** Set by {@link record} alone: the batch is the deployment's own, and may name internal settings. */
    by: 'admin' | 'deployment' = 'admin',
  ): Promise<{ restartRequired: boolean; restartKeys: string[] }> {
    const { toWrite, toClear } = this.plan(entries, by);

    /** The settings this save changed that a running server cannot pick up. */
    const restartKeys: string[] = [];
    for (const { key, value, def } of toWrite) {
      // Compared against the EFFECTIVE value: a setting that was unset was
      // already running on whatever its readers make of "unset" — the layout
      // roots on their defaults, the pointer consent on — so saving that same
      // answer changes nothing a restart would pick up.
      const effective = this.resolve(key) || def.unsetMeans || '';
      if (def.restartToApply && effective !== value) restartKeys.push(key);
    }
    // Every row of the batch lands in ONE transaction, and the cache follows
    // only once it has committed: a batch that fails part-way leaves the
    // rows and the cache as they were. So a save that removes the single
    // sign-on issuer cannot fail with its saved secret left behind.
    await this.db.transaction(async (tx) => {
      // A cleared row goes (a removed setting, a blanked blank-means-default
      // one), and its readers are back on unset from the next read.
      if (toClear.length > 0) await tx.delete(deploymentSettings).where(inArray(deploymentSettings.key, toClear));
      for (const { key, value, def } of toWrite) {
        const encrypted = def.secret === true;
        const stored = encrypted ? this.crypto!.encrypt(value) : value;
        await tx
          .insert(deploymentSettings)
          .values({ key, value: stored, encrypted, updatedBy })
          .onConflictDoUpdate({
            target: deploymentSettings.key,
            set: { value: stored, encrypted, updatedBy, updatedAt: new Date() },
          });
      }
    });
    for (const key of toClear) this.stored.delete(key);
    for (const { key, value } of toWrite) this.stored.set(key, value);
    // In effect on this server-worker now; the others are told ONCE, after the
    // batch has committed, and read the rows again. A batch that failed wrote
    // nothing, so there is nothing to tell.
    if (toClear.length > 0 || toWrite.length > 0) this.announceChange();

    return { restartRequired: restartKeys.length > 0, restartKeys };
  }

  /**
   * What {@link resolve} would answer for each key AFTER saving `entries` —
   * validated by exactly the rules `save` applies, and throwing the same
   * {@link SettingsValidationError}, but writing nothing. It is how a caller
   * checks the values a save would put in effect (the repository connection)
   * before letting the save happen.
   */
  resolveAfter(entries: SettingsBatch): (key: string) => string {
    const { toWrite, toClear } = this.plan(entries);
    return (key) =>
      toClear.includes(key) ? '' : (toWrite.find((w) => w.key === key)?.value ?? this.resolve(key));
  }

  /**
   * Store what the DEPLOYMENT established, internal settings included: the
   * end of a flow that proved each value (see `SettingDef.internal`). The
   * same validation, the same encryption, the same refusal of a setting the
   * environment pins. Never reachable from a request body: the setup routes
   * call {@link save}.
   */
  async record(entries: Record<string, string>, updatedBy: string | null): Promise<void> {
    await this.save(entries, updatedBy, 'deployment');
  }

  /**
   * {@link record} one value ONLY IF NOTHING IS THERE, and say whether it was
   * this call that put it there. The row is the claim for a flow that must
   * happen once across every replica (the starter-pack choice): the insert
   * yields to a row already there, so of two replicas claiming at once the
   * database lets exactly one through. Validated as `record` is; a blank
   * value is no claim (it would be a clear) and answers false.
   */
  async recordIfAbsent(key: string, value: string, updatedBy: string | null): Promise<boolean> {
    const write = this.plan({ [key]: value }, 'deployment').toWrite.find((w) => w.key === key);
    if (!write) return false;
    const encrypted = write.def.secret === true;
    const stored = encrypted ? this.crypto!.encrypt(write.value) : write.value;
    const inserted = await this.db
      .insert(deploymentSettings)
      .values({ key, value: stored, encrypted, updatedBy })
      .onConflictDoNothing({ target: deploymentSettings.key })
      .returning({ key: deploymentSettings.key });
    if (inserted.length === 0) return false;
    this.stored.set(key, write.value);
    this.announceChange();
    return true;
  }

  /**
   * Replace a plain setting's value ONLY IF it still reads `expected` —
   * with `next`, or with nothing when `next` is null — and say whether it
   * was this call that did it. One statement, so of two replicas acting on
   * what they both read, the database lets exactly one through: the other
   * finds the value gone or changed and answers false. For the claim flows
   * that {@link recordIfAbsent} opens: taking over a claim that expired, and
   * releasing one's own without touching a successor's. Plain settings only;
   * `next` is validated as {@link record} would.
   */
  async swapIfValue(key: string, expected: string, next: string | null, updatedBy: string | null): Promise<boolean> {
    const def = this.defs.get(key);
    if (!def || def.secret) return false;
    const same = and(eq(deploymentSettings.key, key), eq(deploymentSettings.value, expected));
    if (next === null) {
      const gone = await this.db.delete(deploymentSettings).where(same).returning({ key: deploymentSettings.key });
      if (gone.length === 0) return false;
      this.stored.delete(key);
      this.announceChange();
      return true;
    }
    const write = this.plan({ [key]: next }, 'deployment').toWrite.find((w) => w.key === key);
    if (!write) return false;
    const swapped = await this.db
      .update(deploymentSettings)
      .set({ value: write.value, updatedBy, updatedAt: new Date() })
      .where(same)
      .returning({ key: deploymentSettings.key });
    if (swapped.length === 0) return false;
    this.stored.set(key, write.value);
    this.announceChange();
    return true;
  }

  /** Validate a batch and return the writes (and the clears) it amounts to; throws on any problem. */
  private plan(
    entries: SettingsBatch,
    by: 'admin' | 'deployment' = 'admin',
  ): {
    toWrite: { key: string; value: string; def: SettingDef }[];
    toClear: string[];
  } {
    const problems: Record<string, string> = {};
    const toWrite: { key: string; value: string; def: SettingDef }[] = [];
    const toClear: string[] = [];

    for (const [key, raw] of Object.entries(entries)) {
      const def = this.defs.get(key);
      if (!def) {
        problems[key] = 'Unknown setting.';
        continue;
      }
      if (def.internal && by !== 'deployment') {
        // Said the way an unknown setting is: what the deployment keeps for
        // itself is not the form's to name, or to learn the names of.
        problems[key] = 'Unknown setting.';
        continue;
      }
      if (this.sourceOf(key) === 'env') {
        problems[key] = `Set by the ${def.envVar} environment variable — change it there.`;
        continue;
      }
      // `null` removes the stored value — of a setting that says it may be
      // removed (`SettingDef.removable`), and of no other.
      if (raw === null) {
        if (def.removable) toClear.push(key);
        else problems[key] = 'This setting cannot be removed.';
        continue;
      }
      const value = raw.trim();
      // A blank means "leave it alone", not "erase it": treating a blank input
      // as a delete would let a stray Enter unconfigure a deployment. The one
      // exception is a setting that SAYS a blank is its default (see
      // `SettingDef.blankMeansDefault`): for it a blank clears the stored row.
      // Otherwise a save removes a stored value only when it names the setting
      // with `null` (above), and only a `removable` setting accepts that.
      if (!value) {
        if (def.blankMeansDefault) toClear.push(key);
        continue;
      }
      const problem = def.validate?.(value);
      if (problem) {
        problems[key] = problem;
        continue;
      }
      if (def.secret && !this.crypto) {
        problems[key] = 'SECRETS_ENC_KEY is not set, so secrets cannot be stored.';
        continue;
      }
      toWrite.push({ key, value, def });
    }

    // The layout trio is the other cross-field rule: three folder names that
    // must all differ. Judged on the layout this save WOULD produce, with the
    // default standing in for anything neither written nor stored — so
    // renaming one folder to what another is already called is refused
    // whichever of the two the save names.
    const layoutKeys = ['knowledgeBaseDir', 'skillsDir', 'pluginsDir'] as const;
    if (toWrite.some((w) => (layoutKeys as readonly string[]).includes(w.key))) {
      const effective = (key: (typeof layoutKeys)[number]) =>
        toWrite.find((w) => w.key === key)?.value || this.resolve(key) || DEFAULT_KB_LAYOUT[key];
      const problem = validateKbLayout({
        knowledgeBaseDir: effective('knowledgeBaseDir'),
        skillsDir: effective('skillsDir'),
        pluginsDir: effective('pluginsDir'),
      });
      // Against the field being written — the first one in the batch — since
      // any of the three could be the one that collides.
      if (problem) {
        const first = toWrite.find((w) => (layoutKeys as readonly string[]).includes(w.key))!;
        problems[first.key] = problem;
      }
    }

    // The checkout folder and the layout are the third cross-field rule: the
    // folder the repository is cloned into may not share a name with any of
    // the repository's own roots, or every path under that root would be read
    // as the checkout itself (see `assertKbDirNameFree`). Judged on what this
    // save would put in effect, like the two rules above, and here rather than
    // only at boot because setup applies a saved layout to the running process
    // without a restart — a save that gets through would take effect at once.
    const collisionKeys = ['kbDirName', ...layoutKeys] as const;
    if (toWrite.some((w) => (collisionKeys as readonly string[]).includes(w.key))) {
      const effective = (key: (typeof collisionKeys)[number]) =>
        toWrite.find((w) => w.key === key)?.value ||
        this.resolve(key) ||
        (key === 'kbDirName' ? 'knowledge-base' : DEFAULT_KB_LAYOUT[key]);
      try {
        assertKbDirNameFree(effective('kbDirName'), {
          knowledgeBaseDir: effective('knowledgeBaseDir'),
          skillsDir: effective('skillsDir'),
          pluginsDir: effective('pluginsDir'),
          agentsFile: DEFAULT_KB_LAYOUT.agentsFile,
        });
      } catch (err) {
        // Against the field this save is writing — the checkout name when that
        // is what moved, else the first layout field in the batch — since
        // either side of the collision could be the one the operator typed.
        const first = toWrite.find((w) => (collisionKeys as readonly string[]).includes(w.key))!;
        problems[first.key] = err instanceof Error ? err.message : String(err);
      }
    }

    if (Object.keys(problems).length > 0) throw new SettingsValidationError(problems);
    return { toWrite, toClear };
  }

  /** Drop stored rows for settings this build no longer defines. */
  async prune(): Promise<void> {
    const known = [...this.defs.keys()];
    if (known.length === 0) return;
    const rows = await this.db.select({ key: deploymentSettings.key }).from(deploymentSettings);
    const orphans = rows
      .map((r) => r.key)
      .filter((k) => !known.includes(k) && !k.startsWith(OIDC_VERIFICATION_PREFIX));
    if (orphans.length > 0) {
      await this.db.delete(deploymentSettings).where(inArray(deploymentSettings.key, orphans));
    }
  }

  /** The single sign-on values in effect, issuer normalized the way the provider uses it. */
  resolveOidcCredentials(): OidcCredentials {
    return {
      issuerUrl: normalizeIssuerUrl(this.resolve('oidcIssuerUrl')),
      clientId: this.resolve('oidcClientId'),
      clientSecret: this.resolve('oidcClientSecret'),
    };
  }

  /**
   * The SSO domain allow-list in effect, as domains (see
   * `parseEmailDomainList`). Empty means no guard. Answers from the
   * environment, else the stored row, at the moment it is asked, so a save
   * is in effect for the next sign-in.
   */
  resolveAllowedEmailDomains(): string[] {
    return parseEmailDomainList(this.resolve('allowedEmailDomains'));
  }

  /**
   * Whether the single sign-on configuration IN EFFECT is verified.
   *
   * The record names the values it was made about by a keyed digest, so it
   * speaks only for those: a changed issuer, application id or secret —
   * through a save or through the environment — reads as unverified until it
   * is proven again, with nothing to remember to reset. The secret itself is
   * never stored here, and a digest keyed with the secrets key cannot be
   * checked against a guess without that key.
   *
   * WHICH IS WHY THERE IS NO RECORD WITHOUT THAT KEY: keyed with a public
   * constant, the digest of a public issuer and application id would let
   * anyone who can read `deployment_settings` (a backup, a replica, a dump)
   * confirm guesses of the secret offline. A salt stored beside it would be
   * read along with it. So with SECRETS_ENC_KEY unset nothing is recorded and
   * a configured deployment reads `unrecordable`.
   *
   * Read from the database, not the in-memory cache: unlike the settings, this
   * changes on a live deployment (every first sign-in), and a sign-in on one
   * replica must show as Verified on the others.
   */
  async oidcVerification(): Promise<OidcVerificationState> {
    const current = this.resolveOidcCredentials();
    if (!current.issuerUrl || !current.clientId || !current.clientSecret) return 'not-configured';
    if (!this.secretsEncKey) return 'unrecordable';
    return this.oidcVerificationOf(current);
  }

  /** What is recorded about one set of single sign-on values — `unverified` when nothing is. */
  async oidcVerificationOf(credentials: OidcCredentials): Promise<OidcRecordState> {
    if (!this.secretsEncKey) return 'unverified';
    const key = this.oidcVerificationKey(credentials);
    const rows = await this.db
      .select({ key: deploymentSettings.key, value: deploymentSettings.value })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.key, key));
    return rows.some((row) => row.key === key && row.value === 'verified') ? 'verified' : 'unverified';
  }

  /**
   * Record what is known about one set of single sign-on values.
   *
   * ONLY EVER UPGRADES, atomically: `verified` overwrites, `unverified` only
   * fills an empty slot. The same values cannot stop being proven by an
   * inconclusive answer — an overlapping check that could not reach the token
   * endpoint says nothing against the sign-in that worked.
   *
   * Records about values no longer in effect are left in place rather than
   * swept: they are inert (nothing reads a key the current values do not hash
   * to), and a sweep racing a save on another replica could delete the record
   * of the values that end up in effect.
   */
  async recordOidcVerification(state: OidcRecordState, credentials: OidcCredentials): Promise<void> {
    // No secrets key, no record: see oidcVerification().
    if (!this.secretsEncKey) return;
    const key = this.oidcVerificationKey(credentials);
    const insert = this.db
      .insert(deploymentSettings)
      .values({ key, value: state, encrypted: false, updatedBy: null });
    if (state === 'unverified') {
      await insert.onConflictDoNothing({ target: deploymentSettings.key });
      return;
    }
    await insert.onConflictDoUpdate({
      target: deploymentSettings.key,
      set: { value: state, encrypted: false, updatedBy: null, updatedAt: new Date() },
    });
  }

  private oidcVerificationKey(credentials: OidcCredentials): string {
    // JSON-encoded, so no issuer, id or secret containing the separator can
    // make two different tuples hash alike.
    const tuple = JSON.stringify([
      normalizeIssuerUrl(credentials.issuerUrl),
      credentials.clientId,
      credentials.clientSecret,
    ]);
    const fingerprint = createHmac('sha256', `hexis-oidc-verification:${this.secretsEncKey}`)
      .update(tuple)
      .digest('hex');
    return `${OIDC_VERIFICATION_PREFIX}${fingerprint}`;
  }

  /**
   * One plain (never sealed) setting as the DATABASE has it now, taken into
   * this replica's cache on the way: for the rare setting a running
   * deployment writes, so a replica that did not serve the write still
   * answers with it. The environment still wins, as in {@link resolve}.
   */
  async reload(key: string): Promise<string> {
    const def = this.defs.get(key);
    if (!def || def.secret) return this.resolve(key);
    const rereadsWhenAsked = this.rereads;
    const rows = await this.db
      .select({ value: deploymentSettings.value, encrypted: deploymentSettings.encrypted })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.key, key));
    // Every row was read again while this one was out, and put in the copy's
    // place: that read is not older than this one in any way this worker can
    // tell, and what this one found is not put over it. (The other way round
    // is covered where the rows are read again: taking this row into the
    // copy is one of this worker's own changes, and makes that read repeat.)
    if (this.rereads !== rereadsWhenAsked) return this.resolve(key);
    const row = rows.find((r) => !r.encrypted);
    if (row) this.stored.set(key, row.value);
    else this.stored.delete(key);
    return this.resolve(key);
  }

  /** Remove one stored row and tell the other server-workers. Only tests call it. */
  async clear(key: string): Promise<void> {
    await this.db.delete(deploymentSettings).where(eq(deploymentSettings.key, key));
    this.stored.delete(key);
    this.announceChange();
  }
}

/** Field-keyed validation failures, so the screen can mark the offending input. */
export class SettingsValidationError extends Error {
  constructor(readonly problems: Record<string, string>) {
    super(`Invalid settings: ${Object.keys(problems).join(', ')}`);
    this.name = 'SettingsValidationError';
  }
}
