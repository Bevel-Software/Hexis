import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import '@utcp/http';
import { CallTemplateSerializer, CommunicationProtocol } from '@utcp/sdk';
import { CodeModeUtcpClient, type CodeModeUtcpClient as Client } from '@utcp/code-mode';
import { registerManual } from '../dispatch.js';
import { CHAIN_TIMEOUT_MAX_MS, chainTimeoutMessage, runToolChain } from '../chain-runtime.js';
import { installChainDeadline, ranOutOfChainTime, withinChainDeadline } from '../chain-deadline.js';

/**
 * How long a tool call inside a chain may run: the time its chain has left,
 * not the http protocol's fixed 30 seconds, and a call cut at that limit says
 * which call it was.
 *
 * Over a real HTTP round-trip, through a real UTCP client and a real isolate.
 * The call over 30 seconds itself is core-backend's loopback test
 * (`mcp.service.test.ts`); here the protocol's own limit is lowered to
 * {@link LIBRARY_LIMIT_MS}, so that running past it takes a fraction of a
 * second.
 */

/** The http protocol's own request limit while a test runs, in place of its 30 seconds. */
const LIBRARY_LIMIT_MS = 300;

interface Seen {
  /** The request's connection closed before the server answered it. */
  cutOff: Promise<void>;
}

let server: Server | undefined;
let client: Client | undefined;
let restoreLibraryLimit: (() => void) | undefined;

afterEach(async () => {
  restoreLibraryLimit?.();
  restoreLibraryLimit = undefined;
  await client?.close().catch(() => {});
  client = undefined;
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((r) => server!.close(() => r()));
  }
  server = undefined;
});

/**
 * A server with two tools, and a client that has them registered: `NS.wait`
 * answers after `body.ms` milliseconds, and `NS.trickle` answers at once and
 * keeps sending its answer, a piece every 50 ms, for `body.ms` milliseconds.
 */
async function serve(): Promise<{ seen: Seen[]; base: string }> {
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
            tools: ['wait', 'trickle'].map((name) => ({
              name,
              description: `Takes \`ms\` milliseconds.`,
              inputs: {
                type: 'object',
                properties: { body: { type: 'object', properties: { ms: { type: 'number' } } } },
              },
              outputs: { type: 'object', properties: {} },
              tags: [],
              tool_call_template: {
                call_template_type: 'http',
                http_method: 'POST',
                url: `${base}/${name}`,
                content_type: 'application/json',
              },
            })),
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
      if (url.pathname === '/trickle') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        const piece = setInterval(() => res.write('.'), 50);
        const end = setTimeout(() => res.end(), ms);
        res.on('close', () => {
          clearInterval(piece);
          clearTimeout(end);
        });
        return;
      }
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
  return { seen, base };
}

/** Lower the http protocol's own request limit to {@link LIBRARY_LIMIT_MS} until the test ends. */
function lowerLibraryLimit(): void {
  const defaults = (CommunicationProtocol.communicationProtocols['http'] as unknown as {
    _axiosInstance: { defaults: { timeout?: number } };
  })._axiosInstance.defaults;
  const was = defaults.timeout;
  defaults.timeout = LIBRARY_LIMIT_MS;
  restoreLibraryLimit = () => {
    defaults.timeout = was;
  };
}

describe('a tool call inside a chain', () => {
  it('may run for the time the chain has left, past the protocol\'s own limit', async () => {
    await serve();
    lowerLibraryLimit();
    const outcome = await runToolChain(client!, 'return NS.wait({ body: { ms: 600 } });', 5_000);
    expect(outcome).toMatchObject({ ok: true, result: { waited: 600 } });
  });

  it('gets its own chain\'s time when two chains run on one client at once', async () => {
    await serve();
    const [short, long] = await Promise.all([
      runToolChain(client!, 'return NS.wait({ body: { ms: 2500 } });', 1_500),
      runToolChain(client!, 'return NS.wait({ body: { ms: 2500 } });', 20_000),
    ]);
    expect(short.ok).toBe(false);
    expect((short as { error: string }).error).toMatch(/`NS\.wait` did not answer within about 1\.\d s, the time left in this chain \(timeout 1500 ms\)/);
    expect(long).toMatchObject({ ok: true, result: { waited: 2500 } });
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

  it('is stopped at that time also while its answer keeps arriving', async () => {
    const { seen } = await serve();
    const started = Date.now();
    const outcome = await runToolChain(client!, 'return NS.trickle({ body: { ms: 10000 } });', 1_500);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect((outcome as { error?: string }).error).toMatch(/`NS\.trickle` did not answer within about 1\.\d s, the time left in this chain \(timeout 1500 ms\)/);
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
  it('keeps the protocol\'s own limit and message, also after a chain ran', async () => {
    await serve();
    lowerLibraryLimit();
    await runToolChain(client!, 'return NS.wait({ body: { ms: 0 } });', 5_000);
    await expect(client!.callTool('NS.wait', { body: { ms: 600 } })).rejects.toThrow(
      `timeout of ${LIBRARY_LIMIT_MS}ms exceeded`,
    );
  });
});

describe('a request a chain bounds', () => {
  it('still stops for a signal of its own, and that stop is not the chain\'s', async () => {
    const { base } = await serve();
    installChainDeadline();
    const requests = (CommunicationProtocol.communicationProtocols['http'] as unknown as {
      _axiosInstance: { request(config: object): Promise<unknown> };
    })._axiosInstance;
    const own = new AbortController();
    const started = Date.now();
    const deadline = AbortSignal.timeout(5_000);
    const request = withinChainDeadline(deadline, () =>
      requests.request({ method: 'POST', url: `${base}/wait`, data: { ms: 5_000 }, signal: own.signal }),
    );
    setTimeout(() => own.abort(), 100);
    const err = await request.catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(err).toMatchObject({ code: 'ERR_CANCELED' });
    expect(ranOutOfChainTime(err, deadline)).toBe(false);
  });
});

describe('ranOutOfChainTime', () => {
  it('claims a cancelled request only once the deadline of its chain is gone', () => {
    const running = new AbortController().signal;
    const gone = AbortSignal.abort();
    expect(ranOutOfChainTime({ code: 'ERR_CANCELED', config: { signal: AbortSignal.abort() } }, running)).toBe(false);
    expect(ranOutOfChainTime({ code: 'ECONNABORTED', config: { timeout: 10_000 } }, gone)).toBe(false);
    expect(ranOutOfChainTime(new Error('canceled'), gone)).toBe(false);
    expect(ranOutOfChainTime(null, gone)).toBe(false);
    // A snapshot of the failure, with no request config, is judged the same.
    expect(ranOutOfChainTime({ code: 'ERR_CANCELED' }, gone)).toBe(true);
  });
});

function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}
