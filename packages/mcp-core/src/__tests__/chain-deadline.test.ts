import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import '@utcp/http';
import { CallTemplateSerializer, CommunicationProtocol } from '@utcp/sdk';
import { CodeModeUtcpClient, type CodeModeUtcpClient as Client } from '@utcp/code-mode';
import { registerManual } from '../dispatch.js';
import { CHAIN_TIMEOUT_MAX_MS, chainTimeoutMessage, runToolChain } from '../chain-runtime.js';
import { ranOutOfChainTime } from '../chain-deadline.js';

/**
 * How long a tool call inside a chain may run: the time its chain has left,
 * not the http protocol's fixed 30 seconds, and a call cut at that limit says
 * which call it was.
 *
 * Over a real HTTP round-trip, through a real UTCP client and a real isolate,
 * with the request limit read from what the protocol's own request client
 * actually sent. The call over 30 seconds itself is core-backend's loopback
 * test (`mcp.service.test.ts`); here the limits are read rather than waited
 * out.
 */

interface Seen {
  /** The request's connection closed before the server answered it. */
  cutOff: Promise<void>;
}

let server: Server | undefined;
let client: Client | undefined;
let ejectLimits: (() => void) | undefined;

afterEach(async () => {
  ejectLimits?.();
  ejectLimits = undefined;
  await client?.close().catch(() => {});
  client = undefined;
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((r) => server!.close(() => r()));
  }
  server = undefined;
});

/**
 * A server with one tool, `NS.wait`, that answers after `body.ms`
 * milliseconds, and a client that has it registered.
 */
async function serve(): Promise<{ seen: Seen[] }> {
  const seen: Seen[] = [];
  let base = '';
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (url.pathname === '/manual') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            utcp_version: '1.1.0',
            manual_version: '1.0.0',
            tools: [
              {
                name: 'wait',
                description: 'Answers after `ms` milliseconds.',
                inputs: {
                  type: 'object',
                  properties: { body: { type: 'object', properties: { ms: { type: 'number' } } } },
                },
                outputs: { type: 'object', properties: {} },
                tags: [],
                tool_call_template: {
                  call_template_type: 'http',
                  http_method: 'POST',
                  url: `${base}/wait`,
                  content_type: 'application/json',
                },
              },
            ],
          }),
        );
        return;
      }
      const ms = Number((JSON.parse(body || '{}') as { ms?: unknown }).ms ?? 0);
      seen.push({
        cutOff: new Promise<void>((resolve) => {
          res.on('close', () => {
            if (!res.writableEnded) resolve();
          });
        }),
      });
      const timer = setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ waited: ms }));
      }, ms);
      res.on('close', () => clearTimeout(timer));
    });
  });
  const port = await new Promise<number>((r) => server!.listen(0, () => r((server!.address() as { port: number }).port)));
  base = `http://127.0.0.1:${port}`;
  client = await CodeModeUtcpClient.create(process.cwd(), { variables: {} } as never);
  const manual = new CallTemplateSerializer().validateDict({
    name: 'NS',
    call_template_type: 'http',
    http_method: 'GET',
    url: `${base}/manual`,
    content_type: 'application/json',
  });
  expect(await registerManual(client, manual)).toEqual({ ok: true });
  return { seen };
}

/** The request limit (`timeout`, ms) of every request the http protocol completes from here on. */
function recordLimits(): number[] {
  const limits: number[] = [];
  const axios = (CommunicationProtocol.communicationProtocols['http'] as unknown as {
    _axiosInstance: {
      interceptors: { response: { use(f: (r: { config: { timeout?: number } }) => unknown): number; eject(id: number): void } };
    };
  })._axiosInstance;
  const id = axios.interceptors.response.use((response) => {
    limits.push(response.config.timeout ?? 0);
    return response;
  });
  ejectLimits = () => axios.interceptors.response.eject(id);
  return limits;
}

describe('a tool call inside a chain', () => {
  it('may run for the time the chain has left, not for the protocol\'s fixed 30 seconds', async () => {
    await serve();
    const limits = recordLimits();
    const outcome = await runToolChain(client!, 'return NS.wait({ body: { ms: 0 } });', 90_000);
    expect(outcome).toMatchObject({ ok: true, result: { waited: 0 } });
    expect(limits).toHaveLength(1);
    expect(limits[0]).toBeGreaterThan(85_000);
    expect(limits[0]).toBeLessThan(90_000);
  });

  it('gets its own chain\'s time when two chains run on one client at once', async () => {
    await serve();
    const limits = recordLimits();
    const [long, short] = await Promise.all([
      runToolChain(client!, 'return NS.wait({ body: { ms: 200 } });', 90_000),
      runToolChain(client!, 'return NS.wait({ body: { ms: 200 } });', 20_000),
    ]);
    expect(long.ok && short.ok).toBe(true);
    const [first, second] = [...limits].sort((a, b) => a - b);
    expect(first).toBeGreaterThan(15_000);
    expect(first).toBeLessThan(20_000);
    expect(second).toBeGreaterThan(85_000);
    expect(second).toBeLessThan(90_000);
  });

  it('that runs out of that time is stopped, names itself, and is let go by the server', async () => {
    const { seen } = await serve();
    const started = Date.now();
    const outcome = await runToolChain(client!, 'return NS.wait({ body: { ms: 10000 } });', 1_500);
    // Stopped before the chain's own limit, so the error is the call's.
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(outcome.ok).toBe(false);
    const error = (outcome as { error: string }).error;
    expect(error).toMatch(/`NS\.wait` did not answer within about 1\.\d s, the time left in this chain \(timeout 1500 ms\)/);
    expect(error).toContain('Ask it for less in one call');
    expect(error).toContain(`raise \`timeout\` (milliseconds, up to a maximum of ${CHAIN_TIMEOUT_MAX_MS})`);
    // The request's connection was closed, so the server can stop working on
    // it, as it does when any caller goes away.
    expect(seen).toHaveLength(1);
    await expect(Promise.race([seen[0]!.cutOff.then(() => 'cut off'), delay(500, 'still open')])).resolves.toBe('cut off');
  });

  it('that each finish in time leave the chain as it was', async () => {
    await serve();
    const outcome = await runToolChain(
      client!,
      'const out = []; for (let i = 0; i < 5; i++) out.push(NS.wait({ body: { ms: 20 } }).waited); return out;',
      30_000,
    );
    expect(outcome).toMatchObject({ ok: true, result: [20, 20, 20, 20, 20] });
  });
});

describe('a chain that runs out of time between calls', () => {
  it('keeps the chain\'s own timeout message', async () => {
    await serve();
    const outcome = await runToolChain(client!, 'NS.wait({ body: { ms: 0 } }); while (true) {}', 1_000);
    expect(outcome).toMatchObject({ ok: false, error: chainTimeoutMessage(1_000) });
  });
});

describe('a tool call outside a chain', () => {
  it('keeps the protocol\'s 30-second limit, also after a chain ran', async () => {
    await serve();
    const limits = recordLimits();
    await runToolChain(client!, 'return NS.wait({ body: { ms: 0 } });', 90_000);
    await client!.callTool('NS.wait', { body: { ms: 0 } });
    expect(limits).toHaveLength(2);
    expect(limits[1]).toBe(30_000);
  });
});

describe('ranOutOfChainTime', () => {
  it('does not claim a timeout of a request no chain bounded', () => {
    expect(ranOutOfChainTime({ code: 'ECONNABORTED', config: { timeout: 10_000 } })).toBe(false);
    expect(ranOutOfChainTime({ code: 'ETIMEDOUT' })).toBe(false);
    expect(ranOutOfChainTime(new Error('timeout of 1000ms exceeded'))).toBe(false);
    expect(ranOutOfChainTime(null)).toBe(false);
  });
});

function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}
