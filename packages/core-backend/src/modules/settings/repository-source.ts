import type { FirstRepositoryFacts } from '../repositories/index.js';
import { DEFAULT_GIT_USERNAME } from '../../shared/git.contract.js';
import { MANAGED_DEFAULT_BRANCH } from './managed-repository.js';

/**
 * WHAT A DEPLOYMENT FROM BEFORE REPOSITORIES HAD ROWS WAS SET UP WITH.
 *
 * A repository is a row of `repositories` now: its address, its token, its
 * default branch. Nobody is asked where a deployment's first one lives
 * (D114, D127): a deployment keeps one itself, and a repository on a host
 * is brought in as a space that mirrors it.
 *
 * Before that, a deployment was given ONE repository through its settings
 * and its environment, in one of three ways: kept by the deployment
 * (`managed`), on GitHub through a GitHub App (`github-app`), or any host by
 * an address and a token (`token`). This file reads those values ONCE, at
 * the start that first finds no row for it, so the deployment keeps the
 * repository it has; they are then cleared where they are stored, and
 * ignored where the environment still sets them (decided 2026-12-14). It is
 * the only place that still knows the three ways.
 */
export const GIT_MODES = ['managed', 'github-app', 'token'] as const;
export type GitMode = (typeof GIT_MODES)[number];

export function isGitMode(value: unknown): value is GitMode {
  return typeof value === 'string' && (GIT_MODES as readonly string[]).includes(value);
}

/** Reads one setting as it is in effect. */
export type SettingReader = (key: string) => string;

/** The settings this file reads once and nothing else reads: stored values are cleared after the copy. */
export const FORMER_REPOSITORY_SETTINGS = ['gitMode', 'kbRepoUrl', 'gitToken', 'gitUsername', 'defaultBranch'] as const;

/**
 * The way the former settings name. One with an address or a token and no
 * mode is `token`: that is what a deployment configured before there was a
 * choice has. One with nothing keeps its own.
 */
export function gitModeIn(read: SettingReader, environmentToken = ''): GitMode {
  const named = read('gitMode').trim();
  if (isGitMode(named)) return named;
  return read('kbRepoUrl') || read('gitToken') || environmentToken ? 'token' : 'managed';
}

/**
 * A repository reached through a GitHub App: which one, and the short-lived
 * token the app is given for it. Implemented by the GitHub App module.
 */
export interface GitHubAppRepository {
  /** `https://github.com/<owner>/<name>.git`, or empty while none is chosen. */
  url(read: SettingReader): string;
  /** The installation token in hand, or null when there is none to give. */
  token(): string | null;
  /**
   * Make sure {@link token} answers with one that is still good. `asked`
   * is for a caller waiting on the answer itself, who is told a failure.
   */
  prepare(opts?: { asked?: boolean; refused?: boolean }): Promise<void>;
  /** Whether the deployment may be pointed at this repository (`owner/name`). */
  permits(repository: string, read: SettingReader): boolean;
  /** Whether the app, its installation and a repository are all there. */
  answered(read: SettingReader): boolean;
}

export interface FormerRepositorySettings {
  /** The deployment's settings, as they are in effect (stored, or the environment's). */
  read: SettingReader;
  /** What the environment gave beyond the settings catalogue: the legacy spellings of the token variable, and a username. */
  fallback?: { username?: string; token?: string };
  /** The address of the repository the GitHub App was pointed at; empty when none. */
  githubAppUrl: (read: SettingReader) => string;
  /** Seal a token for the row (`TokenCrypto`). */
  seal: (token: string) => string;
}

/**
 * What the first repository's row is made of. A deployment whose former
 * settings name a whole repository on a host (an address and a default
 * branch) keeps it; anything less is a deployment that never finished
 * naming one, and it keeps its own, on `main`. `ignored` says what was set
 * and not used, for the log.
 */
export function firstRepositoryFactsFrom(opts: FormerRepositorySettings): { facts: FirstRepositoryFacts; ignored: string | null } {
  const { read } = opts;
  const token = read('gitToken') || opts.fallback?.token || '';
  const mode = gitModeIn(read, opts.fallback?.token);
  const branch = read('defaultBranch').trim();
  const kept = { source: 'managed' as const, url: null, defaultBranch: branch || MANAGED_DEFAULT_BRANCH };
  if (mode === 'managed') return { facts: kept, ignored: null };
  const url = (mode === 'github-app' ? opts.githubAppUrl(read) : read('kbRepoUrl')).trim();
  if (!url || !branch) {
    return {
      facts: { ...kept, defaultBranch: MANAGED_DEFAULT_BRANCH },
      ignored: `the settings name a repository on a host (${mode}) without ${!url ? 'an address' : 'a default branch'}`,
    };
  }
  if (mode === 'github-app') return { facts: { source: 'external', url, defaultBranch: branch }, ignored: null };
  // The name every deployment had when none was set is not a choice: the
  // row keeps a username only when one was, so a host that wants its own
  // (GitLab, Bitbucket) is still answered from the address.
  const username = (read('gitUsername') || opts.fallback?.username || '').trim();
  return {
    facts: {
      source: 'external',
      url,
      defaultBranch: branch,
      credentialSealed: token ? opts.seal(token) : null,
      username: username && username !== DEFAULT_GIT_USERNAME ? username : null,
    },
    ignored: null,
  };
}
