import { parseRetentionWindow } from '@bevel-software/platform-shared';

/**
 * What each form row of the Deployment page says while it is closed: one
 * status, worded as the Specification's table words it. Pure, so the table
 * is pinned line by line in tests; the screen passes in what it already holds.
 */

/** A row's status: the words, and whether they wait on the admin (a dot, dark text) or say something is broken (red). */
export interface RowStatusText {
  text: string;
  waits?: boolean;
  danger?: boolean;
}

/** `https://github.com/acme/kb.git` as `github.com/acme/kb`: the host and path, without scheme, credentials or `.git`. */
function repositoryAddress(url: string): string {
  const trimmed = url.trim();
  let shown: string | null = null;
  try {
    const parsed = new URL(trimmed);
    // `user:secret@host/path` parses too, as scheme `user:` with no host and
    // the secret in its path: not an address read this way.
    if (parsed.host) shown = `${parsed.host}${parsed.pathname}`;
  } catch {
    // No URL: read below.
  }
  // An scp-style `git@host:org/repo.git`, an address with no scheme, or a
  // malformed `https://user:secret@…`: drop any scheme, then everything up to
  // the last `@`, so no user part or credential is ever shown.
  shown ??= trimmed
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^.*@/, '')
    .replace(/^([^/:]+):/, '$1/');
  return shown.replace(/\/+$/, '').replace(/\.git$/i, '');
}

/** Knowledge, skills & tools: where the deployment's repository is. */
export function knowledgeStatus(where: { address?: string; githubRepository?: string; managed?: boolean }): RowStatusText {
  if (where.managed) return { text: 'Kept by this deployment' };
  if (where.githubRepository) return { text: `Connected to github.com/${where.githubRepository}` };
  if (where.address) return { text: `Connected to ${repositoryAddress(where.address)}` };
  return { text: 'Not connected', waits: true };
}

/** Single sign-on: whether a provider is set, and whether a sign-in has proven it. */
export function signOnStatus(
  verification: 'verified' | 'unverified' | 'not-configured' | 'unrecordable' | undefined,
  providerLabel: string | undefined,
): RowStatusText {
  const provider = providerLabel?.trim() || 'Single sign-on';
  switch (verification) {
    case 'verified':
      return { text: `${provider}, verified` };
    case 'unverified':
      return { text: `${provider}, sign in once to verify`, waits: true };
    case 'unrecordable':
      // Set up, but the server cannot keep a proof: SECRETS_ENC_KEY is the admin's to set.
      return { text: `${provider}, verification not recorded`, waits: true };
    default:
      return { text: 'Optional, not set up' };
  }
}

/** The retention in force, as the Save bar names it (`365 days`, `kept forever`). */
export function retentionInForce(saved: string | undefined): string {
  // The audit runtime's own rule: what it does not read as a window
  // (`1e2`, `0x10`, `30.0`) it keeps forever.
  const window = parseRetentionWindow(saved ?? '');
  if (window === null || window === 'forever') return 'kept forever';
  return window.days === 1 ? '1 day' : `${window.days} days`;
}

/** Audit log: how long its records are kept. */
export function auditStatus(saved: string | undefined): RowStatusText {
  const inForce = retentionInForce(saved);
  return { text: inForce === 'kept forever' ? 'Default, records kept forever' : `Records kept ${inForce}` };
}

/** A closed row that holds an edit: it says so, and what is saved. */
export function unsavedStatus(saved: RowStatusText): RowStatusText {
  return { text: `Unsaved changes. Saved: ${saved.text.charAt(0).toLowerCase()}${saved.text.slice(1)}`, waits: true };
}

/**
 * What the Save bar says is not saved. In a row with one field, the value
 * still in force; in a row with several, the label of the edited field, and
 * how many more.
 */
export function notSavedNote(edited: readonly string[], single: { inForce: string } | null): string {
  if (single) return `Not saved, still ${single.inForce}`;
  const [first, ...more] = edited;
  return more.length > 0 ? `Not saved: "${first}" and ${more.length} more` : `Not saved: "${first}"`;
}
