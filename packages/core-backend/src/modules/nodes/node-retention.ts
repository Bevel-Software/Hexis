import { parseRetentionWindow } from '@bevel-software/platform-shared';
import { logger } from '../../shared/logging.js';
import type { INodeStore, INodeVersionStore } from './nodes.contract.js';

const log = logger('node-retention');

/** How long versions and deleted nodes are kept when the deployment says nothing (D95). */
export const DEFAULT_VERSION_RETENTION_DAYS = 365;

/** How often, at most, one process sweeps. */
const SWEEP_INTERVAL_MS = 60 * 60_000;

/**
 * The window from the setting's text: blank is the default, zero or less is
 * forever (null), a whole number is that many days. Anything else is the
 * default too, so a typing mistake never keeps everything or removes more.
 */
export function versionRetentionDaysFrom(raw: string): number | null {
  if (raw.trim() === '') return DEFAULT_VERSION_RETENTION_DAYS;
  const window = parseRetentionWindow(raw);
  if (window === 'forever') return null;
  return window === null ? DEFAULT_VERSION_RETENTION_DAYS : window.days;
}

export interface NodeRetentionDeps {
  versions: Pick<INodeVersionStore, 'pruneOlderThan'>;
  nodes: Pick<INodeStore, 'purgeDeletedBefore'>;
  /** The window in days, read at each sweep; null keeps everything. */
  days(): number | null;
  now?: () => number;
}

/**
 * Earlier versions and deleted nodes do not stay for ever: past the window
 * they are removed, so the database does not fill up (D60, D95). A node that
 * is not deleted keeps what it holds now, whatever its age; only its history
 * goes.
 *
 * Nothing runs on a timer. A sweep is asked for when a version is saved, runs
 * at most once an hour in one process, and is never awaited by the save.
 */
export class NodeRetention {
  private lastSweepAt = 0;

  constructor(private readonly deps: NodeRetentionDeps) {}

  /** Sweep when the last one is an hour old. Never throws. */
  async maybeSweep(): Promise<void> {
    const now = (this.deps.now ?? Date.now)();
    if (now - this.lastSweepAt < SWEEP_INTERVAL_MS) return;
    this.lastSweepAt = now;
    try {
      const days = this.deps.days();
      if (days === null) return;
      const cutoff = new Date(now - days * 24 * 60 * 60_000);
      const nodes = await this.deps.nodes.purgeDeletedBefore(cutoff);
      const versions = await this.deps.versions.pruneOlderThan(cutoff);
      if (nodes > 0 || versions > 0) log.info(`removed ${versions} versions and ${nodes} deleted nodes older than ${days} days`);
    } catch (err) {
      log.warn('the sweep of old versions failed and will be tried again:', { err });
    }
  }
}
