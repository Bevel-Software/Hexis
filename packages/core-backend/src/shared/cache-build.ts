import { performance } from 'node:perf_hooks';
import { logger } from './logging.js';
import { diagnostics } from './diagnostics/registry.js';

const log = logger('cache-build');

export type CacheName = 'skills' | 'plugins' | 'plugin-links' | 'tools' | 'access-model' | 'access-model-at-ref' | 'file-tree';
export interface CacheBuildScope {
  cache: CacheName;
  workspaceId?: string;
  generation: number;
}
export interface CacheBuildLine extends CacheBuildScope {
  build: number;
  startedAt: string;
  ms: number;
  ok: boolean;
}

/** Emit only build metadata. Do not include results or error details. */
export function logCacheBuild(line: CacheBuildLine): void {
  const { cache, workspaceId, build, generation, startedAt, ms, ok } = line;
  log.info('build finished', {
    cache,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    build, generation, startedAt, ms, ok,
  });
}

/** Measure one attempt. Preserve its result or rejection. */
export async function cacheBuild<T>(scope: CacheBuildScope, load: () => Promise<T>): Promise<T> {
  const build = diagnostics.nextBuildNumber();
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const endTrack = diagnostics.trackCacheBuild(build, scope);
  let ok = false;
  try {
    const result = await load();
    ok = true;
    return result;
  } finally {
    endTrack(ok);
    logCacheBuild({ ...scope, build, startedAt, ms: performance.now() - start, ok });
  }
}
