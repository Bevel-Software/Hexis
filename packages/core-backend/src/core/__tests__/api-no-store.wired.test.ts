import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The middleware's behavior is cheap to test against a small express app (see
 * `api-no-store.test.ts`). The root itself cannot boot in a unit test (it
 * wants a database, a git host and a disk), so this test reads the root the
 * way `bot-check-wired.test.ts` does: the default must be set on `/api`
 * before any router runs, or a route without its own Cache-Control answers
 * headerless and a browser caches it heuristically.
 */

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../create-core-server.ts');

describe('the core server wires apiNoStore', () => {
  it('sets the default on /api before the routers run', async () => {
    const source = await fs.readFile(serverRoot, 'utf-8');
    const mount = source.indexOf("app.use('/api', apiNoStore);");
    expect(mount, 'create-core-server mounts apiNoStore on /api').toBeGreaterThan(-1);
    const firstRouter = source.indexOf("app.use('/api', createMcpRoutes(");
    expect(firstRouter, 'the middleware mounts before the first /api router').toBeGreaterThan(mount);
  });
});
