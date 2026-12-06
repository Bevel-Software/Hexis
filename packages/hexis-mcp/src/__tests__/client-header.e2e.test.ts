import { describe, expect, it, beforeAll, afterAll, afterEach, vi } from 'vitest';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * END-TO-END: the local proxy reports the harness behind it.
 *
 * The real CLI runs as a child process in KEY MODE against a stub deployment,
 * and the test speaks the harness side of the stdio protocol: an `initialize`
 * that names the client. The stub records every request's headers. What this
 * pins, from the spec ("The local proxy reports the harness"):
 *
 * - "Key mode sends the header": after the harness's `initialize` named
 *   `claude-code/2.1.3`, the CLI's REST read and its MCP request carry
 *   `X-Bevel-Client: claude-code/2.1.3` — so the workspace can name the harness,
 *   not the proxy's own MCP client.
 * - "Harness without a name": an `initialize` that names no client sends no
 *   header.
 * - The held `initialize` is still answered: the hold reads the name, it does
 *   not swallow the message.
 */

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** tsx is not this package's dependency; borrow the workspace's copy to run src/cli.ts directly. */
function resolveTsxLoader(): string {
  const repoRoot = path.resolve(pkgDir, '..', '..');
  return createRequire(path.join(repoRoot, 'packages', 'core-backend', 'package.json')).resolve('tsx');
}

const INITIALIZE = (clientInfo: unknown): string =>
  `${JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo },
  })}\n`;

let stub: http.Server;
let base = '';
let home = '';
/** Headers of every `/api/config` request, in order — the first upstream read the CLI makes. */
const configRequests: http.IncomingHttpHeaders[] = [];
/** Headers of every request to the workspace's MCP endpoint — the remote manual's transport. */
const mcpRequests: http.IncomingHttpHeaders[] = [];

beforeAll(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'hexis-client-header-'));
  stub = http.createServer((req, res) => {
    if (req.url === '/api/config') {
      configRequests.push(req.headers);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ mcpUrl: `${base}/api/mcp`, agentInstructions: false }));
      return;
    }
    if (req.url?.startsWith('/api/agent/all-tools') || req.url?.startsWith('/api/agent/tools/list_local_tools')) {
      // No manuals: discovery goes on to the workspace's own MCP endpoint.
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ manuals: [], tools: [] }));
      return;
    }
    if (req.url?.startsWith('/api/mcp')) mcpRequests.push(req.headers);
    // Every other request, the MCP endpoint included, is refused: the test
    // needs only the headers the MCP request arrived with.
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
});

afterEach(() => {
  configRequests.length = 0;
  mcpRequests.length = 0;
});

afterAll(async () => {
  stub.closeAllConnections?.();
  await new Promise<void>((resolve) => stub.close(() => resolve()));
  await fs.rm(home, { recursive: true, force: true });
});

/** One CLI run: the harness side writes to its stdin and reads its stdout. */
function runCli() {
  const cli = spawn(
    process.execPath,
    [
      '--import',
      pathToFileURL(resolveTsxLoader()).href,
      path.join(pkgDir, 'src', 'cli.ts'),
      '--url',
      base,
      '--key',
      'bevel_e2e',
    ],
    { cwd: pkgDir, env: { ...process.env, HEXIS_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let out = '';
  cli.stdout!.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
  let stderr = '';
  cli.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  // Registered at spawn, so a child that already exited is not waited for again.
  const exited = new Promise<void>((resolve) => cli.once('exit', () => resolve()));
  return {
    write(message: string): void {
      cli.stdin!.write(message);
    },
    /** The stdout so far, parsed as JSON-RPC messages (complete lines only). */
    messages(): Array<{ id?: unknown; result?: unknown }> {
      return out
        .split('\n')
        .filter((l) => l.trim())
        .flatMap((l) => {
          try {
            return [JSON.parse(l)];
          } catch {
            return [];
          }
        });
    },
    async kill(): Promise<void> {
      if (cli.exitCode === null && cli.signalCode === null) cli.kill('SIGKILL');
      await exited;
      if (process.env.VERBOSE_E2E && stderr) process.stderr.write(stderr);
    },
  };
}

describe('the proxy reports the harness', () => {
  it(
    "carries the initialize's client on upstream requests, and still answers the initialize",
    { timeout: 60_000 },
    async () => {
      const cli = runCli();
      try {
        // The harness names itself in its first message.
        cli.write(INITIALIZE({ name: 'claude-code', version: '2.1.3' }));

        // The first upstream read carries the header (spec: key mode sends the header).
        await vi.waitFor(() => expect(configRequests.length).toBeGreaterThan(0), { timeout: 30_000 });
        expect(configRequests[0]!['x-bevel-client']).toBe('claude-code/2.1.3');

        // The remote manual's MCP transport carries it too, beside the key.
        await vi.waitFor(() => expect(mcpRequests.length).toBeGreaterThan(0), { timeout: 30_000 });
        expect(mcpRequests[0]!['x-bevel-client']).toBe('claude-code/2.1.3');
        expect(mcpRequests[0]!.authorization).toBe('Bearer bevel_e2e');

        // The held initialize was replayed: the proxy's server answers it.
        await vi.waitFor(
          () =>
            expect(
              cli.messages().some((m) => m.id === 1 && m.result !== undefined),
            ).toBe(true),
          { timeout: 30_000 },
        );
      } finally {
        await cli.kill();
      }
    },
  );

  it('sends no header when the harness names no client', { timeout: 60_000 }, async () => {
    const cli = runCli();
    try {
      cli.write(INITIALIZE({ name: '' }));

      await vi.waitFor(() => expect(configRequests.length).toBeGreaterThan(0), { timeout: 30_000 });
      expect(configRequests[0]!['x-bevel-client']).toBeUndefined();
    } finally {
      await cli.kill();
    }
  });
});
