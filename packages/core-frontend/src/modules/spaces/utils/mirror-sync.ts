import type { SpaceCrMirror, SpaceMirror, SpaceSyncDirection } from '../services/spaces.api';

/** How a mirror syncs, as the settings page and the New space dialog both edit it. */
export interface MirrorSync {
  syncDirection: SpaceSyncDirection;
  /** Null: change requests are not mirrored. */
  crMirror: SpaceCrMirror | null;
}

/** What a new mirror starts with: edited in Hexis, change requests not mirrored. */
export const DEFAULT_MIRROR_SYNC: MirrorSync = { syncDirection: 'hexis', crMirror: null };

/** What the pill of a mirror says, and what hovering it adds, for each direction. */
export const MIRROR_PILL: Record<SpaceSyncDirection, { label: string; title: string }> = {
  hexis: { label: 'Git backup', title: 'Backed up to a git repository' },
  both: { label: 'Git · both ways', title: 'Synced both ways with a git repository' },
};

/** A repository's address as a person reads it: no scheme, no `.git`, and no host when the host is GitHub. */
export function repositoryLabel(url: string): string {
  return url
    .trim()
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/^[^@/]+@/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
    .replace(/^github\.com\//i, '');
}

/** The last part of a repository's address or of a folder: what a space made from it is named until the person says otherwise. */
export function lastSegment(path: string): string {
  return repositoryLabel(path).split('/').filter(Boolean).pop() ?? '';
}

/**
 * Whether the last sync failed because the repository refused the token.
 * The server says why a sync failed in a sentence, with no word for the
 * reason, so this reads the sentence. Any other failure is shown as the
 * server wrote it.
 */
export function tokenWasRefused(mirror: Pick<SpaceMirror, 'lastSyncError'>): boolean {
  const said = mirror.lastSyncError;
  if (!said) return false;
  return /\btoken\b|credential|authenticat|unauthori[sz]ed|permission denied|\b40[13]\b/i.test(said);
}
