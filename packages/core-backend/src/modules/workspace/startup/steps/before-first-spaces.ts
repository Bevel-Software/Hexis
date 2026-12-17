import type { OnServerStart } from '../on-server-start.js';

/**
 * A step of the one migration from before spaces: it runs while the
 * deployment's first spaces have not been made (`made` answers false), and
 * does nothing from then on. The first spaces are made right after the
 * phase that runs these steps, so a deployment that comes from an earlier
 * release runs them at its first start on this one, and a deployment that
 * has its spaces never walks a repository for them again.
 */
export function beforeFirstSpaces(step: OnServerStart, made: () => boolean): OnServerStart {
  return {
    name: step.name,
    run: async (ctx) => (made() ? { outcome: 'ok' } : step.run(ctx)),
  };
}
