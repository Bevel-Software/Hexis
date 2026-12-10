import { formatRelativeTime } from '../../../lib/utils';
import type { RowStatusText } from '../../setup';
import type { AppRegistration } from '../services/app-registrations.api';

/**
 * What the "App registrations" row says, worded as its Specification words
 * it. Pure, so every line is pinned in tests; the row passes in the list and
 * the moment.
 */

const DAY = 24 * 60 * 60_000;
/** From when an expiry needs the admin: the warning starts 30 days before. */
export const EXPIRY_WARNING_DAYS = 30;

export type SecretState = 'expired' | 'soon' | 'later' | 'none';

/** A registration's name, or its client ID when it has none. */
export function displayName(r: Pick<AppRegistration, 'name' | 'clientId'>): string {
  return r.name?.trim() ? r.name : r.clientId;
}

export function secretState(r: Pick<AppRegistration, 'secretExpiresAt'>, now: number): SecretState {
  if (!r.secretExpiresAt) return 'none';
  const left = new Date(r.secretExpiresAt).getTime() - now;
  if (left <= 0) return 'expired';
  return left <= EXPIRY_WARNING_DAYS * DAY ? 'soon' : 'later';
}

/** Whole days until the expiry. */
function daysLeft(expiresAt: string, now: number): number {
  return Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / DAY));
}

/** "in 12 days", "tomorrow", "today". */
function inDays(expiresAt: string, now: number): string {
  const d = daysLeft(expiresAt, now);
  return d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d}\u00a0days`;
}

export function formatExpiryDate(at: string): string {
  return new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function people(n: number): string {
  return n === 1 ? '1\u00a0person' : `${n}\u00a0people`;
}

/** Can the admin extend it: its secret has expired or expires within 30 days. */
export function canExtend(r: Pick<AppRegistration, 'secretExpiresAt'>, now: number): boolean {
  const state = secretState(r, now);
  return state === 'expired' || state === 'soon';
}

/** The one line under a registration's name. */
export function secretLine(r: AppRegistration, now: number): string {
  switch (secretState(r, now)) {
    case 'expired':
      return r.people > 0
        ? `Secret expired ${formatRelativeTime(r.secretExpiresAt, now)}, the ${people(r.people)} who ${r.people === 1 ? 'uses' : 'use'} it cannot sign\u00a0in`
        : `Secret expired ${formatRelativeTime(r.secretExpiresAt, now)}`;
    case 'soon':
      return `Secret expires ${inDays(r.secretExpiresAt!, now)}`;
    case 'later':
      return `Secret expires ${formatExpiryDate(r.secretExpiresAt!)}`;
    default:
      return 'Secret does not expire';
  }
}

/** The closed row's status: the first of Requirement 7's cases that applies, or null while it loads. */
export function closedStatus(
  list: { status: 'loading' } | { status: 'error' } | { status: 'ready'; registrations: AppRegistration[] },
  now: number,
): RowStatusText | null {
  if (list.status === 'loading') return null;
  if (list.status === 'error') return { text: 'Could not load', danger: true };
  const rows = list.registrations;
  const expired = rows.filter((r) => secretState(r, now) === 'expired');
  if (expired.length > 0) {
    const n = expired.reduce((sum, r) => sum + r.people, 0);
    const forWhom = n > 0 ? ` for ${people(n)}` : '';
    return {
      text:
        expired.length === 1
          ? `Secret expired: ${displayName(expired[0]!)} fails${forWhom}`
          : `${expired.length} secrets expired: their apps fail${forWhom}`,
      danger: true,
    };
  }
  const soon = rows.filter((r) => secretState(r, now) === 'soon');
  if (soon.length > 0) {
    return {
      text:
        soon.length === 1
          ? `${displayName(soon[0]!)}: secret expires ${inDays(soon[0]!.secretExpiresAt!, now)}`
          : `${soon.length} secrets expire soon`,
      waits: true,
    };
  }
  if (rows.length > 0) {
    const first = displayName(rows[0]!);
    return { text: rows.length === 1 ? first : `${first} and ${rows.length - 1} more` };
  }
  return { text: 'Optional, no apps registered' };
}
