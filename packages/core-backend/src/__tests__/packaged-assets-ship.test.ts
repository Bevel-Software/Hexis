import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentGuideDir, coreMigrationsDir, defaultStarterPacksDir, mcpAppDir } from '../assets.js';

/**
 * Every asset folder this package reads at run time has to reach the places
 * the package is shipped from: the npm tarball (`files` in package.json) and
 * the Docker image (the runtime stage of the repository's Dockerfile, which
 * copies each folder by name).
 *
 * The second list is the one nothing else checks. `agent-guide/` was added to
 * `assets.ts` and to `files`, but not to the Dockerfile, and no test or CI job
 * builds the image: the folder was simply absent from every image built from
 * dev. It is read while the tool list is composed, so the first request for
 * any tool on the deployment failed, and every agent surface with it
 * (2026-10-06). A folder named here and missing from either list fails this
 * test instead.
 *
 * `mcp-app/` was the same omission one release later — caught here rather
 * than on a deployment. It holds the `ui://` view `resources/read` serves, so
 * an image without it answered `tools/list` with no view on `open_page` and
 * `resources/list` with nothing, and the page-in-chat quietly degraded to
 * text on every real build.
 */
const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const repoRoot = path.resolve(packageRoot, '..', '..');

/** The folders assets.ts locates, as names under the package root. */
const ASSET_DIRS = [
  coreMigrationsDir(),
  agentGuideDir(),
  mcpAppDir(),
  defaultStarterPacksDir(),
].map((dir) =>
  path.basename(dir),
);

describe('the asset folders this package reads at run time', () => {
  it('are the four assets.ts names, with no kb-template', () => {
    expect(ASSET_DIRS.sort()).toEqual(['agent-guide', 'mcp-app', 'migrations', 'starter-packs']);
  });

  it('exist in the source tree', () => {
    for (const dir of ASSET_DIRS) {
      expect(fs.statSync(path.join(packageRoot, dir)).isDirectory(), dir).toBe(true);
    }
  });

  it('are in the npm tarball', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as { files: string[] };
    for (const dir of ASSET_DIRS) {
      expect(pkg.files, `${dir} missing from package.json "files"`).toContain(dir);
    }
  });

  it('are copied into the Docker image by the runtime stage', () => {
    const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
    for (const dir of ASSET_DIRS) {
      const line = `COPY --from=builder /app/packages/core-backend/${dir} packages/core-backend/${dir}`;
      expect(dockerfile, `Dockerfile does not copy ${dir} into the image`).toContain(line);
    }
  });

  it('are the only folders besides dist the runtime stage copies from this package', () => {
    const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
    const copied = [...dockerfile.matchAll(/^COPY --from=builder \/app\/packages\/core-backend\/(\S+) /gm)].map((m) => m[1]);
    expect(copied.filter((dir) => dir !== 'dist').sort()).toEqual([...ASSET_DIRS].sort());
    expect(copied).not.toContain('kb-template');
  });
});
