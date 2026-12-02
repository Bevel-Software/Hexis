import { describe, expect, it, beforeAll, afterAll, afterEach } from 'vitest';
import http from 'node:http';
import '@utcp/mcp'; // side effect: registers the 'mcp' call-template protocol the manual uses
import { remoteManualTemplate, REMOTE_MANUAL_NAME } from '../manuals.js';
import { fetchAgentInstructions, resolveDeployment } from '../deployment.js';
import { agentDisplayName, clientHeaderValue, MAX_CLIENT_PART_LENGTH, reportedClient } from '../handshake.js';
import type { HexisMcpConfig } from '../config.js';

/**
 * The harness the proxy reports upstream, at both request builders the header
 * travels on: the remote manual's MCP transport (every tool call of the
 * session) and the REST reads (`getJson`). The value is the config's
 * `client`, which the CLI takes from the handshake; a process-tree guess
 * becomes no header at all.
 */

describe('clientHeaderValue (the header value)', () => {
  it('joins name and version with a slash, and sends the name alone without a version', () => {
    expect(clientHeaderValue({ name: 'claude-code', version: '2.1.3' })).toBe('claude-code/2.1.3');
    expect(clientHeaderValue({ name: 'pi' })).toBe('pi');
    expect(clientHeaderValue({ name: 'pi', version: '' })).toBe('pi');
  });

  it('URI-encodes each part, so a space or a slash cannot break the value', () => {
    expect(clientHeaderValue({ name: 'visual studio code', version: '1.9.2' })).toBe('visual%20studio%20code/1.9.2');
    expect(clientHeaderValue({ name: 'x', version: '1.0/2' })).toBe('x/1.0%2F2');
  });

  it('sends nothing for an unusable name, and the bare name for an unusable version', () => {
    expect(clientHeaderValue(null)).toBeNull();
    expect(clientHeaderValue({ name: '   ', version: '1' })).toBeNull();
    expect(clientHeaderValue({ name: 'a'.repeat(MAX_CLIENT_PART_LENGTH + 1), version: '1' })).toBeNull();
    expect(clientHeaderValue({ name: 'a\nb', version: '1' })).toBeNull();
    expect(clientHeaderValue({ name: 'claud\ud800e', version: '1' })).toBeNull();
    expect(clientHeaderValue({ name: 'pi', version: 'a'.repeat(MAX_CLIENT_PART_LENGTH + 1) })).toBe('pi');
    expect(clientHeaderValue({ name: 'pi', version: '0.\ud80052.0' })).toBe('pi');
  });
});

describe('reportedClient (what the CLI puts in the config)', () => {
  it("reports the harness's own word, and never the process-tree guess", () => {
    expect(reportedClient({ name: 'claude-code', version: '2.1.3', guessed: false })).toBe('claude-code/2.1.3');
    expect(reportedClient({ name: 'cursor', version: '1.4' })).toBe('cursor/1.4');
    expect(reportedClient({ name: 'claude', version: '1.0', guessed: true })).toBeUndefined();
    expect(reportedClient(null)).toBeUndefined();
    expect(reportedClient({ name: '   ' })).toBeUndefined();
  });
});

describe('agentDisplayName', () => {
  it('looks a name up on own properties only, so prototype keys read as names', () => {
    expect(agentDisplayName({ name: '__proto__' })).toBe('Proto');
    expect(agentDisplayName({ name: 'constructor' })).toBe('Constructor');
  });
});

describe('the remote manual template', () => {
  const headersOf = (template: unknown) =>
    (template as { config: { mcpServers: Record<string, { headers: Record<string, string> }> } }).config.mcpServers[
      REMOTE_MANUAL_NAME
    ]!.headers;

  it('reports the client it is given beside the credential', () => {
    const headers = headersOf(remoteManualTemplate('https://x.example/api/mcp', 'bevel_k', 'claude-code/2.1.3'));
    expect(headers.Authorization).toBe('Bearer bevel_k');
    expect(headers['X-Bevel-Client']).toBe('claude-code/2.1.3');
  });

  it('carries no client header without a client', () => {
    const headers = headersOf(remoteManualTemplate('https://x.example/api/mcp', 'bevel_k'));
    expect(headers['X-Bevel-Client']).toBeUndefined();
    expect(headers.Authorization).toBe('Bearer bevel_k');
  });
});

describe('the REST reads (getJson)', () => {
  let stub: http.Server;
  let base = '';
  const seen: http.IncomingHttpHeaders[] = [];

  beforeAll(async () => {
    stub = http.createServer((req, res) => {
      seen.push(req.headers);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ mcpUrl: `${base}/api/mcp` }));
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    stub.closeAllConnections?.();
    await new Promise<void>((resolve) => stub.close(() => resolve()));
  });

  afterEach(() => {
    seen.length = 0;
  });

  it("reports the config's client on a deployment read", async () => {
    const config: HexisMcpConfig = { baseUrl: base, connectionKey: 'bevel_k', client: 'cursor/1.4' };
    await resolveDeployment(config);
    expect(seen[0]!['x-bevel-client']).toBe('cursor/1.4');
  });

  it('sends no client header for a config without a client', async () => {
    const config: HexisMcpConfig = { baseUrl: base, connectionKey: 'bevel_k' };
    await resolveDeployment(config);
    expect(seen[0]!['x-bevel-client']).toBeUndefined();
  });

  it('keeps two configs apart in one process: each read reports its own client', async () => {
    await resolveDeployment({ baseUrl: base, connectionKey: 'bevel_a', client: 'claude-code/2.1.3' });
    await resolveDeployment({ baseUrl: base, connectionKey: 'bevel_b', client: 'pi/0.52.0' });
    expect(seen.map((h) => h['x-bevel-client'])).toEqual(['claude-code/2.1.3', 'pi/0.52.0']);
  });

  it('keeps the client header and drops the key on a redirect to another host', async () => {
    // localhost and 127.0.0.1 are different origins, so fetch treats the
    // redirect as cross-origin: it strips Authorization, not custom headers.
    const redirector = http.createServer((req, res) => {
      res.writeHead(307, { Location: `${base}${req.url}` });
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, 'localhost', resolve));
    try {
      const key = 'bevel_k';
      const client = 'claude-code/2.1.3';
      await fetchAgentInstructions({ baseUrl: base, connectionKey: key, client });
      expect(seen[0]!.authorization).toBe(`Bearer ${key}`); // a direct read carries the key
      seen.length = 0;
      const port = (redirector.address() as { port: number }).port;
      await fetchAgentInstructions({ baseUrl: `http://localhost:${port}`, connectionKey: key, client });
      expect(seen[0]!['x-bevel-client']).toBe('claude-code/2.1.3');
      expect(seen[0]!.authorization).toBeUndefined();
    } finally {
      redirector.closeAllConnections?.();
      await new Promise<void>((resolve) => redirector.close(() => resolve()));
    }
  });
});
