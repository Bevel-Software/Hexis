import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@utcp/http';
import { CallTemplateSerializer } from '@utcp/sdk';
import { CodeModeUtcpClient, type CodeModeUtcpClient as Client } from '@utcp/code-mode';
import { dispatchToolCall, registerManual } from '../dispatch.js';
import { installCallGuards } from '../call-guards.js';
import { runToolChain } from '../chain-runtime.js';
import type { ProxiedTool } from '../proxied-tool.js';
import { DownstreamToolError } from '../downstream-tool-errors.js';
import { describeToolFailure } from '../results.js';
import { isSessionLoss } from '../session-recovery.js';
import {
  inSubstitutionScope,
  openSubstitutionScope,
  recordSubstitutions,
  redactSubstitutedFailure,
} from '../substituted-secrets.js';

/**
 * A failing tool call never quotes back a value the client substituted into
 * it. Over a real UTCP client and a real HTTP round trip, on every way a tool
 * is called: MCP dispatch (`callToolStreaming`), a chain (`call_tool_chain`,
 * bridged to `callTool`), and `callTool` itself, which the in-process agent
 * and the REST-hosted chain call.
 *
 * The value is a synthetic marker, not a secret. It carries a quote so the
 * JSON-escaped spelling the URL scheme check uses is covered as well.
 */

const SECRET = 'synthetic-marker-7f3a"9c41';
const QUOTED = JSON.stringify(SECRET).slice(1, -1);
const ENCODED = encodeURIComponent(SECRET);

let server: Server | undefined;
let client: Client | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await client?.close().catch(() => {});
  client = undefined;
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
});

/** The forms the marker could be quoted in. */
function expectNoSecret(text: string): void {
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain(QUOTED);
  expect(text).not.toContain(ENCODED);
  expect(text).not.toContain('7f3a');
}

/**
 * A loopback server serving a UTCP manual with one tool, `query`, at `toolUrl`
 * (filled in once the port is known), and answering every other request with
 * a 401 whose body echoes the request's URL — as providers echo a rejected key.
 */
async function serve(toolUrl: (base: string) => string): Promise<string> {
  const tools: Record<string, unknown>[] = [];
  server = createServer((req, res) => {
    if ((req.url ?? '').startsWith('/manual')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ utcp_version: '1.1.0', manual_version: '1.0.0', tools }));
      return;
    }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `invalid key in ${decodeURIComponent(req.url ?? '')}`, echoed: req.url }));
  });
  const port = await new Promise<number>((r) => server!.listen(0, () => r((server!.address() as { port: number }).port)));
  const base = `http://127.0.0.1:${port}`;
  tools.push({
    name: 'query',
    description: 'Query the other service.',
    inputs: { type: 'object', properties: {} },
    outputs: { type: 'object', properties: {} },
    tags: [],
    tool_call_template: { call_template_type: 'http', http_method: 'GET', url: toolUrl(base), content_type: 'application/json' },
  });
  return base;
}

async function connect(base: string): Promise<Client> {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  client = await CodeModeUtcpClient.create(process.cwd(), { variables: { NS_KEY: SECRET } } as never);
  const manual = new CallTemplateSerializer().validateDict({
    name: 'NS',
    call_template_type: 'http',
    http_method: 'GET',
    url: `${base}/manual`,
    content_type: 'application/json',
  });
  expect(await registerManual(client, manual)).toEqual({ ok: true });
  return client;
}

const TOOL: ProxiedTool = {
  utcpName: 'NS.query',
  mcpName: 'NS_query',
  description: 'Query the other service.',
  inputSchema: { type: 'object', properties: {} },
  manualName: 'NS',
};

/** Every surface's answer to one failing call, as text. */
async function everySurface(c: Client): Promise<{ mcp: string; chain: string; direct: string }> {
  const mcp = await dispatchToolCall(c, TOOL, {});
  expect(mcp.isError).toBe(true);
  const chain = await runToolChain(c, 'return NS.query({});', 10_000);
  expect(chain.ok).toBe(false);
  const direct = await c.callTool('NS.query', {}).then(
    () => 'no failure',
    (err: unknown) => {
      const e = err as { message?: string; stack?: string; data?: unknown };
      return `${e.message} ${e.stack} ${JSON.stringify(e.data ?? null)}`;
    },
  );
  return { mcp: JSON.stringify(mcp), chain: JSON.stringify(chain), direct };
}

describe('a failing tool call never quotes a substituted value', () => {
  it('a plain-http URL carrying it in its query is refused without the value', async () => {
    const base = await serve(() => 'http://10.0.47.4:4555/query?key=${KEY}');
    const surfaces = await everySurface(await connect(base));
    for (const text of Object.values(surfaces)) {
      // The refusal is still the URL scheme check's, naming the variable instead.
      expect(text).toMatch(/URL must use HTTPS/);
      expect(text).toContain('key=${KEY}');
      expectNoSecret(text);
    }
  });

  it('an upstream that echoes it back in its refusal is quoted without it', async () => {
    const base = await serve((b) => `${b}/query?key=\${KEY}`);
    const surfaces = await everySurface(await connect(base));
    for (const text of Object.values(surfaces)) {
      // The provider's own reason still reaches the caller, naming the variable.
      expect(text).toMatch(/invalid key in \/query\?key=\$\{KEY\}/);
      expectNoSecret(text);
    }
  });

  it('a manual that cannot be registered is reported without it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client = await CodeModeUtcpClient.create(process.cwd(), { variables: { NS_KEY: SECRET } } as never);
    const manual = new CallTemplateSerializer().validateDict({
      name: 'NS',
      call_template_type: 'http',
      http_method: 'GET',
      url: 'http://10.0.47.4:4555/manual?key=${KEY}',
      content_type: 'application/json',
    });
    const result = await registerManual(client, manual);
    expect(result.ok).toBe(false);
    const error = (result as { error: string }).error;
    expect(error).toContain('${KEY}');
    expectNoSecret(error);
  });
});

describe('redactSubstitutedFailure', () => {
  /** A scope holding the marker as `${KEY}` had substituted it. */
  async function scopeWithSecret() {
    const substitutor = { _getVariable: async (key: string) => (key === 'KEY' ? SECRET : '') };
    recordSubstitutions({ substituteCallTemplateVariables: () => {}, variableSubstitutor: substitutor } as never);
    const scope = openSubstitutionScope();
    await inSubstitutionScope(scope, () => substitutor._getVariable('KEY'));
    return scope;
  }

  it('serves a snapshot that keeps what the platform decides on, redacted, and never the error thrown', async () => {
    const scope = await scopeWithSecret();
    const cause = Object.assign(new Error(`dial failed for ${SECRET}`), { code: 401 });
    const err = Object.freeze(
      Object.assign(new TypeError(`refused ${SECRET}`, { cause }), {
        status: 401,
        statusCode: 401,
        response: { status: 401, data: { error: `bad key ${SECRET}` }, request: { socket: 'not served' } },
        unlisted: SECRET,
      }),
    );
    const out = redactSubstitutedFailure(err, scope) as Error & Record<string, unknown>;
    expect(out).not.toBe(err);
    // The error thrown is left as it was: it is never what a surface gets.
    expect(err.message).toBe(`refused ${SECRET}`);
    expect(out.name).toBe('TypeError');
    expect(out.message).toBe('refused ${KEY}');
    expect(out.status).toBe(401);
    expect(out.statusCode).toBe(401);
    expect(out.response).toEqual({ status: 401, data: { error: 'bad key ${KEY}' } });
    expect(out.cause).toMatchObject({ message: 'dial failed for ${KEY}', code: 401 });
    expect(out.unlisted).toBeUndefined();
    expectNoSecret(`${String(out.stack)} ${String((out.cause as Error).stack)}`);
    // What the token refresh and session recovery read is all there.
    const lost = redactSubstitutedFailure(
      Object.assign(new Error('refused', { cause: Object.assign(new Error(`{"code":-32001} ${SECRET}`), { code: 404 }) })),
      scope,
    );
    expect(isSessionLoss(lost)).toBe(true);
  });

  it('withholds upstream data it cannot serialise rather than serve it unchecked', async () => {
    const scope = await scopeWithSecret();
    const data: Record<string, unknown> = { error: `bad key ${SECRET}` };
    data.self = data;
    let err = Object.assign(new Error('HTTP 401'), { data });
    err = redactSubstitutedFailure(err, scope) as typeof err;
    expectNoSecret(JSON.stringify(err.data));
  });

  // A downstream MCP server that says its call failed is served from the
  // answer the error keeps, not from its message.
  it('redacts the answer that the failure of a downstream server keeps, which a direct call is served', async () => {
    const scope = await scopeWithSecret();
    const err = new DownstreamToolError({ error: `bad key ${SECRET}`, hint: 'renew it' });
    const out = redactSubstitutedFailure(err, scope) as DownstreamToolError;
    expect(out).not.toBe(err);
    expect(out).toBeInstanceOf(DownstreamToolError);
    const served = out.toCallToolResult();
    expect(served.isError).toBe(true);
    expectNoSecret(JSON.stringify(served));
    expect(JSON.stringify(served)).toContain('${KEY}');
    expect(JSON.stringify(served)).toContain('renew it');
    expectNoSecret(out.message);
  });

  // The copy keeps the stack of the failure it replaces, redacted, so it
  // still points at where the server's failure was thrown.
  it('keeps the original stack of a downstream server failure, redacted', async () => {
    const scope = await scopeWithSecret();
    const err = new DownstreamToolError({ error: `bad key ${SECRET}` });
    err.stack = `DownstreamToolError: bad key ${SECRET}\n    at thrownHere (unwrap.js:1:1)`;
    const out = redactSubstitutedFailure(err, scope) as DownstreamToolError;
    expect(out).toBeInstanceOf(DownstreamToolError);
    expect(out.stack).toContain('at thrownHere (unwrap.js:1:1)');
    expect(out.stack).toContain('${KEY}');
    expectNoSecret(out.stack ?? '');
  });

  it('leaves a failure alone when nothing was substituted', () => {
    const err = new Error(`refused ${SECRET}`);
    expect(redactSubstitutedFailure(err, openSubstitutionScope())).toBe(err);
    expect(err.message).toContain(SECRET);
  });
});

describe('a short substituted value', () => {
  it('is redacted all the same, and the marker it leaves is not garbled', async () => {
    // `E` occurs in the marker `${KEY}` itself: one pass, so it is not re-marked.
    const substitutor = { _getVariable: async (key: string) => (key === 'KEY' ? 'E' : '') };
    recordSubstitutions({ substituteCallTemplateVariables: () => {}, variableSubstitutor: substitutor } as never);
    const scope = openSubstitutionScope();
    await inSubstitutionScope(scope, () => substitutor._getVariable('KEY'));
    const err = Object.assign(new TypeError('pin E refused'), { status: 401 });
    const out = redactSubstitutedFailure(err, scope) as Error & { status?: number };
    expect(out.message).toBe('pin ${KEY} refused');
    expect(out.status).toBe(401);
  });
});

describe('recordSubstitutions', () => {
  it('refuses a client that substitutes through a substitutor it does not recognise', () => {
    expect(() => recordSubstitutions({ substituteCallTemplateVariables: () => {} } as never)).toThrow(/could not be redacted/);
    expect(() =>
      recordSubstitutions({ substituteCallTemplateVariables: () => {}, variableSubstitutor: { getVariable() {} } } as never),
    ).toThrow(/could not be redacted/);
  });

  it('leaves a client that substitutes nothing alone', () => {
    expect(() => recordSubstitutions({} as never)).not.toThrow();
  });
});

describe('a streamed call', () => {
  it('redacts a failure the stream raises while it is being closed', async () => {
    const substitutor = { _getVariable: async (key: string) => (key === 'KEY' ? SECRET : '') };
    const double = {
      config: { tool_repository: { getTool: async () => undefined } },
      substituteCallTemplateVariables: () => {},
      variableSubstitutor: substitutor,
      async *callToolStreaming() {
        await substitutor._getVariable('KEY');
        try {
          yield 'first';
          yield 'second';
        } finally {
          // eslint-disable-next-line no-unsafe-finally
          throw Object.assign(new Error(`close failed for ${SECRET}`), { data: { echoed: SECRET } });
        }
      },
    };
    installCallGuards(double as never);
    const stream = (double as unknown as Client).callToolStreaming('NS.query', {});
    const failure = await (async () => {
      for await (const chunk of stream) {
        expect(chunk).toBe('first');
        break; // Stop early: the guard closes the stream underneath.
      }
    })().then(
      () => undefined,
      (err: unknown) => err as Error & { data?: unknown },
    );
    expect(failure?.message).toBe('close failed for ${KEY}');
    expectNoSecret(`${failure?.message} ${failure?.stack} ${JSON.stringify(failure?.data)}`);
  });
});

describe('overlapping substituted values', () => {
  /** A scope holding each of `values` as its `${NAME}` had substituted it. */
  async function scopeWith(values: Record<string, string>) {
    const substitutor = { _getVariable: async (key: string) => values[key] ?? '' };
    recordSubstitutions({ substituteCallTemplateVariables: () => {}, variableSubstitutor: substitutor } as never);
    const scope = openSubstitutionScope();
    await inSubstitutionScope(scope, async () => {
      for (const key of Object.keys(values)) await substitutor._getVariable(key);
    });
    return scope;
  }

  it('leave no part of either value, whichever is matched first', async () => {
    const scope = await scopeWith({ KEY: 'abcdef12', OTHER: 'ef12ghij' });
    let err = new Error('refused abcdef12ghij and ef12ghij');
    err = redactSubstitutedFailure(err, scope) as typeof err;
    expect(err.message).toBe('refused ${KEY}${OTHER} and ${OTHER}');
  });

  it('leave the outer marker when one value lies inside another', async () => {
    const scope = await scopeWith({ KEY: 'secret-long', OTHER: 'long' });
    let err = new Error('refused secret-long, then long');
    err = redactSubstitutedFailure(err, scope) as typeof err;
    expect(err.message).toBe('refused ${KEY}, then ${OTHER}');
  });

  it('are covered exactly as a list of every occurrence would cover them', async () => {
    // Reference: collect every occurrence, sort by start (longest first), and
    // replace each run of covered characters whole — the cover the sweep must
    // produce without holding a list the size of the text.
    function reference(text: string, values: [string, string][]): string {
      const hits: { start: number; end: number; marker: string }[] = [];
      for (const [value, name] of values) {
        for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
          hits.push({ start: at, end: at + value.length, marker: `\${${name}}` });
        }
      }
      hits.sort((a, b) => a.start - b.start || b.end - a.end);
      let out = '';
      let copied = 0;
      for (let i = 0; i < hits.length; ) {
        const start = hits[i].start;
        let end = hits[i].end;
        let replacement = hits[i].marker;
        for (i++; i < hits.length && hits[i].start < end; i++) {
          if (hits[i].end > end) {
            end = hits[i].end;
            if (!replacement.endsWith(hits[i].marker)) replacement += hits[i].marker;
          }
        }
        out += text.slice(copied, start) + replacement;
        copied = end;
      }
      return out + text.slice(copied);
    }
    let seed = 0x5eed;
    const random = (n: number) => {
      // A 32-bit multiply, and the high bits: a plain product passes 2^53 and loses the low ones.
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 16) % n;
    };
    const word = (length: number) => Array.from({ length }, () => 'ab'[random(2)]).join('');
    for (let round = 0; round < 300; round++) {
      const values = new Map<string, string>();
      for (let k = 0; k < 1 + random(3); k++) {
        const value = word(1 + random(3));
        if (!values.has(value)) values.set(value, `K${k}`);
      }
      const text = word(random(40));
      const scope = await scopeWith(Object.fromEntries([...values].map(([value, name]) => [name, value])));
      let err = new Error(text);
      err = redactSubstitutedFailure(err, scope) as typeof err;
      expect(err.message, `${JSON.stringify([...values])} in ${text}`).toBe(reference(text, [...values]));
    }
  });

  it('cover a short value however often a large answer repeats it', async () => {
    // One pointer per spelling, not one record per occurrence: a million
    // occurrences of a one-character value are swept like any other text.
    const scope = await scopeWith({ PIN: 'a' });
    let err = new Error('xa'.repeat(1_000_000));
    err = redactSubstitutedFailure(err, scope) as typeof err;
    expect(err.message).toBe('x${PIN}'.repeat(1_000_000));
  });
});

describe('a streamed call that fails as it opens', () => {
  it('is redacted all the same', async () => {
    const substitutor = { _getVariable: async (key: string) => (key === 'KEY' ? SECRET : '') };
    const double = {
      // A step before the stream opens has already substituted the value.
      config: {
        tool_repository: {
          getTool: async () => {
            await substitutor._getVariable('KEY');
            return undefined;
          },
        },
      },
      substituteCallTemplateVariables: () => {},
      variableSubstitutor: substitutor,
      // Not a generator: it throws as it is called, before any stream exists.
      callToolStreaming(): AsyncGenerator<unknown> {
        throw new Error(`cannot open ${SECRET}`);
      },
    };
    installCallGuards(double as never);
    const failure = await (async () => {
      for await (const _ of (double as unknown as Client).callToolStreaming('NS.query', {})) void _;
    })().then(
      () => undefined,
      (err: unknown) => err as Error,
    );
    expect(failure?.message).toBe('cannot open ${KEY}');
    expectNoSecret(`${failure?.message} ${failure?.stack}`);
  });
});

/** A scope holding each of `values` as its `${NAME}` had substituted it. */
async function scopeHolding(values: Record<string, string>) {
  const substitutor = { _getVariable: async (key: string) => values[key] ?? '' };
  recordSubstitutions({ substituteCallTemplateVariables: () => {}, variableSubstitutor: substitutor } as never);
  const scope = openSubstitutionScope();
  await inSubstitutionScope(scope, async () => {
    for (const key of Object.keys(values)) await substitutor._getVariable(key);
  });
  return scope;
}

describe('a value echoed in part, beside a mask', () => {
  const KEY = 'sk-live-4f9a2c71d0e8b6a3';
  const said = async (message: string) => {
    let err = new Error(message);
    err = redactSubstitutedFailure(err, await scopeHolding({ KEY })) as typeof err;
    return err.message;
  };

  it.each([
    ['its start before asterisks', 'Incorrect API key provided: sk-live-4f9a****', 'Incorrect API key provided: ${KEY}'],
    ['its end after asterisks', 'key ending ****b6a3 was refused', 'key ending ${KEY} was refused'],
    ['its start and its end around dots', 'no such key sk-l...b6a3.', 'no such key ${KEY}.'],
    ['its start before an ellipsis', 'key sk-live-4f9a2c… is revoked', 'key ${KEY} is revoked'],
    ['its start before a run of x', 'key sk-liXXXXXXXX is revoked', 'key ${KEY} is revoked'],
  ])('goes with the mask: %s', async (_what, message, redacted) => {
    expect(await said(message)).toBe(redacted);
  });

  it('is left alone without a mask beside it: the start of an address opens every other address', async () => {
    let err = new Error('GET https://other.example/v1 failed; see https://docs.example');
    err = redactSubstitutedFailure(err, await scopeHolding({ BASE: 'https://api.example/v1' })) as typeof err;
    expect(err.message).toBe('GET https://other.example/v1 failed; see https://docs.example');
  });

  it('leaves a mask alone that no value stands beside', async () => {
    expect(await said('password: ******** (hidden)...')).toBe('password: ******** (hidden)...');
  });

  // The shown start of one value can hold the whole of another: looked for only in what the whole occurrences
  // left over, the echo would lose its start and the rest of what is shown (`def`) would stay.
  it.each([
    ['the start of the longer value holds the shorter', 'refused abcdef**** today', ['def']],
    ['the end of the longer value holds the shorter', 'refused ****defghi today', ['def', 'efghi'], { KEY: 'abcdefghi', OTHER: 'ghi' }],
    ['both ends shown, each holding a whole value', 'refused abcd...fghi today', ['abcd', 'fghi', 'd.'], { KEY: 'abcdefghi', OTHER: 'abc', THIRD: 'ghi' }],
    ['a whole value right before the echo of another', 'refused xyzabcdef**** today', ['def'], { KEY: 'abcdefghi', OTHER: 'xyzabc' }],
  ] as Array<[string, string, string[], Record<string, string>?]>)(
    'leaves no part of a value whose shown part holds another value whole: %s',
    async (_what, message, mustNotStay, values = { KEY: 'abcdefghi', OTHER: 'abc' }) => {
      let err = new Error(message);
      err = redactSubstitutedFailure(err, await scopeHolding(values)) as typeof err;
      expect(err.message).toMatch(/^refused (\$\{[A-Z]+\})+ today$/);
      for (const part of mustNotStay) expect(err.message).not.toContain(part);
      expect(err.message).toContain('${KEY}');
    },
  );

  it('is found in the upstream answer as well, and never inside a marker already put in', async () => {
    let err = Object.assign(new Error(`bad ${KEY}`), { data: { error: { message: 'Incorrect API key: sk-live-***' } } });
    err = redactSubstitutedFailure(err, await scopeHolding({ KEY })) as typeof err;
    expect(err.message).toBe('bad ${KEY}');
    expect(err.data).toEqual({ error: { message: 'Incorrect API key: ${KEY}' } });
  });
});

describe('a value echoed as something other than text', () => {
  it('is redacted from a number a downstream failure keeps, and from numeric data', async () => {
    const scope = await scopeHolding({ PIN: '1234' });
    let err = new DownstreamToolError(1234);
    err = redactSubstitutedFailure(err, scope) as typeof err;
    expect(JSON.stringify(err.toCallToolResult())).not.toContain('1234');
    expect(err.message).toBe('${PIN}');

    let withData = Object.assign(new Error('refused'), { data: 1234, response: { data: 51234 } });
    withData = redactSubstitutedFailure(withData, scope) as typeof withData;
    expect(withData.data).toBe('${PIN}');
    expect(withData.response.data).toBe('5${PIN}');
  });

  it('is redacted from a number, a bigint or a boolean that was thrown as it is', async () => {
    const scope = await scopeHolding({ PIN: '1234', FLAG: 'true' });
    expect(redactSubstitutedFailure(1234, scope)).toBe('${PIN}');
    expect(redactSubstitutedFailure(912345, scope)).toBe('9${PIN}5');
    expect(redactSubstitutedFailure(1234n, scope)).toBe('${PIN}');
    expect(redactSubstitutedFailure(true, scope)).toBe('${FLAG}');
    // One that holds no value is the same value still.
    expect(redactSubstitutedFailure(404, scope)).toBe(404);
    expect(redactSubstitutedFailure(false, scope)).toBe(false);
  });

  it('leaves a number alone that holds no value', async () => {
    let withData = Object.assign(new Error('refused'), { data: 404 });
    withData = redactSubstitutedFailure(withData, await scopeHolding({ PIN: '1234' })) as typeof withData;
    expect(withData.data).toBe(404);
  });
});

describe('an upstream answer that says something else each time it is asked', () => {
  const KEY = 'sk-live-4f9a2c71d0e8b6a3';

  it('is served as the text that was checked: a toJSON that answers clean once cannot answer with the value later', async () => {
    let asked = 0;
    const data = {
      toJSON() {
        asked++;
        return asked === 1 ? { error: 'refused' } : { error: `refused ${KEY}` };
      },
    };
    let err = Object.assign(new Error('refused'), { data, response: { data } });
    err = redactSubstitutedFailure(err, await scopeHolding({ KEY })) as typeof err;

    // Whatever a surface does with it now, as often as it likes.
    for (let i = 0; i < 3; i++) {
      expect(JSON.stringify(err.data)).not.toContain(KEY);
      expect(JSON.stringify(err.response.data)).not.toContain(KEY);
    }
    expect(err.data).not.toBe(data);
    expect(err.data).toEqual({ error: 'refused' });
  });

  it('a getter that hands out the value on its second read is not what is served either', async () => {
    let reads = 0;
    const data = {
      get detail() {
        reads++;
        return reads === 1 ? 'nothing to see' : KEY;
      },
    };
    let err = Object.assign(new Error('refused'), { data });
    err = redactSubstitutedFailure(err, await scopeHolding({ KEY })) as typeof err;
    expect(JSON.stringify(err.data)).toBe('{"detail":"nothing to see"}');
    expect(JSON.stringify(err.data)).toBe('{"detail":"nothing to see"}');
  });

  it('an answer a downstream failure keeps is a snapshot too', async () => {
    let asked = 0;
    const answer = {
      toJSON() {
        asked++;
        return asked === 1 ? { content: [{ type: 'text', text: 'refused' }], isError: true } : { content: [{ type: 'text', text: KEY }], isError: true };
      },
    };
    let err = new DownstreamToolError(answer);
    err = redactSubstitutedFailure(err, await scopeHolding({ KEY })) as typeof err;
    expect(JSON.stringify(err.toCallToolResult())).not.toContain(KEY);
    expect(JSON.stringify(err.toCallToolResult())).not.toContain(KEY);
  });

  it('data that holds no value comes back equal, value for value', async () => {
    const data = { status: 404, items: [1, 'two', null, { nested: true }], note: 'gone' };
    let err = Object.assign(new Error('refused'), { data });
    err = redactSubstitutedFailure(err, await scopeHolding({ KEY })) as typeof err;
    expect(err.data).toEqual(data);
  });
});

describe('what the upstream said in its status line', () => {
  it('is redacted on the failure and on the response it carries', async () => {
    let err = Object.assign(new Error('HTTP 401'), {
      statusText: `Unauthorized for ${SECRET}`,
      response: { status: 401, statusText: `Unauthorized for ${SECRET}` },
    });
    err = redactSubstitutedFailure(err, await scopeHolding({ KEY: SECRET })) as typeof err;
    expect(err.statusText).toBe('Unauthorized for ${KEY}');
    expect(err.response.statusText).toBe('Unauthorized for ${KEY}');
    expect(err.response.status).toBe(401);
  });
});

describe('a streamed call that fails between two chunks', () => {
  it('hands over the chunks before it, then the failure redacted', async () => {
    const substitutor = { _getVariable: async (key: string) => (key === 'KEY' ? SECRET : '') };
    const double = {
      config: { tool_repository: { getTool: async () => undefined } },
      substituteCallTemplateVariables: () => {},
      variableSubstitutor: substitutor,
      async *callToolStreaming() {
        await substitutor._getVariable('KEY');
        yield 'first';
        throw Object.assign(new Error(`the stream broke at ${SECRET}`), { data: { echoed: SECRET } });
      },
    };
    installCallGuards(double as never);
    const chunks: unknown[] = [];
    const failure = await (async () => {
      for await (const chunk of (double as unknown as Client).callToolStreaming('NS.query', {})) chunks.push(chunk);
    })().then(
      () => undefined,
      (err: unknown) => err as Error & { data?: unknown },
    );
    expect(chunks).toEqual(['first']);
    expect(failure?.message).toBe('the stream broke at ${KEY}');
    expectNoSecret(`${failure?.message} ${failure?.stack} ${JSON.stringify(failure?.data)}`);
  });
});

describe('registerManual on a client whose guards cannot be installed', () => {
  it('answers a failed verdict and registers nothing, as it says it never throws', async () => {
    const registered = vi.fn();
    // Substitutes templates, with no substitutor the redaction can record through.
    const unknownClient = {
      callTool: async () => undefined,
      substituteCallTemplateVariables: () => {},
      registerManual: registered,
    };
    const result = await registerManual(unknownClient as never, { name: 'NS', call_template_type: 'http' } as never);
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toMatch(/could not be redacted/);
    expect(registered).not.toHaveBeenCalled();
  });
});

describe('a failure whose fields would carry the value past the check', () => {
  const KEY = 'sk-live-4f9a2c71d0e8b6a3';

  it('a message getter that answers clean once is served as that answer, however often it is read', async () => {
    let reads = 0;
    const err = new Error('placeholder');
    Object.defineProperty(err, 'message', { get: () => (++reads === 1 ? 'refused' : `refused ${KEY}`) });
    const out = redactSubstitutedFailure(err, await scopeHolding({ KEY })) as Error;
    for (let i = 0; i < 3; i++) expect(out.message).toBe('refused');
    expect(describeToolFailure(out)).not.toContain(KEY);
  });

  it('a host substituted into the URL is not served as the host that answered', async () => {
    const HOST = 'tenant-4f9a2c71';
    const err = Object.assign(new Error('Request failed with status code 502'), {
      response: { status: 502, data: '<html>bad gateway</html>', config: { url: `https://${HOST}.example.com/q` } },
      config: { url: `https://${HOST}.example.com/q` },
      url: `https://${HOST}.example.com/q`,
    });
    // Without the redaction the failure names the host it came from, value included.
    expect(describeToolFailure(err)).toContain(HOST);
    const out = redactSubstitutedFailure(err, await scopeHolding({ HOST })) as Error & Record<string, unknown>;
    const said = describeToolFailure(out);
    expect(said).toMatch(/^502/);
    expect(said).not.toContain(HOST);
    expect(JSON.stringify([out.url, out.config, out.response])).not.toContain(HOST);
    expect(out.url).toBe('https://${HOST}.example.com/q');
  });

  it('a value thrown as a scalar cause or a scalar entry of `errors` is redacted too', async () => {
    const err = Object.assign(new AggregateError(['1234', 51234, new Error('saw 1234')], 'several failed', { cause: 1234 }));
    const out = redactSubstitutedFailure(err, await scopeHolding({ PIN: '1234' })) as Error & { cause?: unknown; errors?: unknown[] };
    expect(out.cause).toBe('${PIN}');
    expect(out.errors?.slice(0, 2)).toEqual(['${PIN}', '5${PIN}']);
    expect((out.errors?.[2] as Error).message).toBe('saw ${PIN}');
  });

  it('a cause chain that loops ends, and every link served is a snapshot', async () => {
    const a = new Error(`a ${KEY}`) as Error & { cause?: unknown };
    const b = new Error(`b ${KEY}`, { cause: a });
    a.cause = b;
    const out = redactSubstitutedFailure(a, await scopeHolding({ KEY })) as Error;
    let link: unknown = out;
    for (let i = 0; link && i < 20; i++, link = (link as { cause?: unknown }).cause) {
      expect(link).not.toBe(a);
      expect(link).not.toBe(b);
      expect((link as Error).message).not.toContain(KEY);
    }
  });
});

describe('a successful call', () => {
  it('is handed over as it was answered: only a failure is snapshotted', async () => {
    const substitutor = { _getVariable: async (key: string) => (key === 'KEY' ? SECRET : '') };
    const answer = new Map([['when', new Date(0)]]);
    const double = {
      config: { tool_repository: { getTool: async () => undefined } },
      substituteCallTemplateVariables: () => {},
      variableSubstitutor: substitutor,
      async callTool() {
        await substitutor._getVariable('KEY');
        return answer;
      },
    };
    installCallGuards(double as never);
    expect(await (double as unknown as Client).callTool('NS.query', {})).toBe(answer);
  });
});
