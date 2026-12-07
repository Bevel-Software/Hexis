/**
 * The Audit log's retention window: its one rule, for both sides of the app.
 * The backend's setting validator refuses a save by it, the audit runtime
 * prunes by it, and the Deployment page says by it what is in force — so the
 * page cannot name a window the runtime does not keep.
 *
 * A positive whole number of days is the window; blank, zero or a negative
 * number is "keep forever", the deployment's choice, made the same way
 * whether typed on the Deployment page or set through `AUDIT_RETENTION_DAYS`.
 * Anything else is not a window at all: the validator refuses the save, and
 * the reader, which cannot refuse, keeps everything and says so.
 */
export type RetentionWindow = { days: number } | 'forever';

/** The window a retention setting names, or null when it names none this rule accepts. */
export function parseRetentionWindow(raw: string): RetentionWindow | null {
  const trimmed = raw.trim();
  if (trimmed === '') return 'forever';
  if (!/^-?\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n > 0 ? { days: n } : 'forever';
}
