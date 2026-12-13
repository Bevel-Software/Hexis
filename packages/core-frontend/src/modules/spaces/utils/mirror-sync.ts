import type { SpaceCrMirror, SpaceSyncDirection } from '../services/spaces.api';

/** How a mirror syncs, as the settings page and the New space dialog both edit it. */
export interface MirrorSync {
  syncDirection: SpaceSyncDirection;
  /** Null: change requests are not mirrored. */
  crMirror: SpaceCrMirror | null;
}

/** What a new mirror starts with: edited in Hexis, change requests not mirrored. */
export const DEFAULT_MIRROR_SYNC: MirrorSync = { syncDirection: 'hexis', crMirror: null };
