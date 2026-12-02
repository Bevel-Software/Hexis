import { describe, expect, it, vi } from 'vitest';
import type { CodeModeUtcpClient } from '@utcp/code-mode';
import type { ProxiedTool } from '../proxied-tool.js';
import { dispatchToolCall } from '../dispatch.js';
import { describeToolFailure, mcpImageResult } from '../results.js';
import { DownstreamToolError } from '../downstream-tool-errors.js';

const tool: ProxiedTool = {
  utcpName: 'KNOWLEDGE_BASE.read_file',
  mcpName: 'read_file',
  description: 'the read_file tool',
  inputSchema: { type: 'object', properties: {} },
  manualName: 'KNOWLEDGE_BASE',
};

function clientYielding(chunks: unknown[], error?: Error): CodeModeUtcpClient {
  return {
    callToolStreaming: async function* () {
      yield* chunks;
      if (error) throw error;
    },
  } as unknown as CodeModeUtcpClient;
}

describe('dispatchToolCall', () => {
  it('emits the single chunk of a plain http tool as the result, with no progress', async () => {
    const onProgress = vi.fn(async () => {});
    const result = await dispatchToolCall(clientYielding([{ ok: true }]), tool, {}, onProgress);
    expect(result).toEqual({ content: [{ type: 'text', text: '{"ok":true}' }] });
    expect(onProgress).not.toHaveBeenCalled();
  });

  it('turns every chunk but the last into a progress notification', async () => {
    const onProgress = vi.fn(async () => {});
    const result = await dispatchToolCall(clientYielding(['one', 'two', 'three']), tool, {}, onProgress);
    expect(result).toEqual({ content: [{ type: 'text', text: 'three' }] });
    expect(onProgress.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['one', 'two']);
  });

  it('reports a stream that ends without a chunk as a tool error, not a "null" result', async () => {
    const result = await dispatchToolCall(clientYielding([]), tool, {});
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toMatch(/read_file.*produced no output/);
  });

  it('reports a mid-stream failure as a tool error naming the tool', async () => {
    const result = await dispatchToolCall(clientYielding(['partial'], new Error('boom')), tool, {});
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toMatch(/read_file.*failed.*boom/);
  });

  describe('a result too large to hand over whole', () => {
    const saved: string[] = [];
    const park = { limit: 100, write: vi.fn(async (text: string) => (saved.push(text), { ref: '__tool_chain_spill__/r1.json', bytes: text.length })) };
    const big = { issues: Array.from({ length: 40 }, (_, i) => ({ key: `HELP-${i}`, summary: 'a request' })) };
    const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

    it('is saved whole and answered by its reference, how to read it, and how it starts', async () => {
      saved.length = 0;
      const result = await dispatchToolCall(clientYielding([big]), tool, {}, undefined, { park });
      const whole = JSON.stringify(big);
      expect(saved).toEqual([whole]);
      expect(result.content).toHaveLength(1);
      expect(text(result)).toContain(`The "read_file" result is ${whole.length} characters, more than the 100 one result holds here`);
      expect(text(result)).toContain(`saved whole as \`__tool_chain_spill__/r1.json\` (${whole.length} bytes) and is not shown`);
      expect(text(result)).toContain('Read it with `read_file`: that ref as `path`');
      expect(text(result)).toContain('call the tool again asking for less');
      expect(text(result)).toContain(`It starts:\n${whole.slice(0, 60)}`);
      expect(result.isError).toBeUndefined();
      // Never the whole result a second way.
      const structured = await dispatchToolCall(clientYielding([big]), tool, {}, undefined, { park, structured: true });
      expect(structured.structuredContent).toBeUndefined();
    });

    it('leaves a result that fits, a picture, and every result of a surface that parks nothing, as they are', async () => {
      saved.length = 0;
      park.write.mockClear();
      expect(await dispatchToolCall(clientYielding([{ ok: true }]), tool, {}, undefined, { park })).toEqual({ content: [{ type: 'text', text: '{"ok":true}' }] });
      const picture = mcpImageResult('x'.repeat(500), 'image/png', 'a picture');
      const shown = await dispatchToolCall(clientYielding([picture]), tool, {}, undefined, { park });
      expect(shown.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
      expect(text(await dispatchToolCall(clientYielding([big]), tool, {}))).toBe(JSON.stringify(big));
      expect(park.write).not.toHaveBeenCalled();
    });

    it('answers the whole result when it cannot be saved: the whole answer beats none', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const failing = { limit: 100, write: async () => Promise.reject(new Error('store away')) };
      try {
        expect(text(await dispatchToolCall(clientYielding([big]), tool, {}, undefined, { park: failing }))).toBe(JSON.stringify(big));
      } finally {
        warn.mockRestore();
      }
    });

    it("parks an MCP server's failed answer the same way, still marked as the failure it is, and the note still follows", async () => {
      saved.length = 0;
      const refusal = `HTTP 403: ${'you may not read this row. '.repeat(20)}`;
      const failed = new DownstreamToolError({ content: [{ type: 'text', text: refusal }], isError: true });
      const result = await dispatchToolCall(clientYielding([], failed), tool, {}, undefined, { park, accessFailureNote: async () => 'Check your credential.' });
      expect(result.isError).toBe(true);
      expect(saved).toEqual([refusal]);
      expect(text(result)).toContain('saved whole as `__tool_chain_spill__/r1.json`');
      expect(result.content.at(-1)).toEqual({ type: 'text', text: 'Check your credential.' });
    });

    it('says the saved size in bytes, which is what read_file slices by', async () => {
      saved.length = 0;
      const umlauts = { text: 'ä'.repeat(120) };
      const result = await dispatchToolCall(clientYielding([umlauts]), tool, {}, undefined, { park: { limit: 100, write: async (t: string) => ({ ref: 'r', bytes: Buffer.byteLength(t) }) } });
      const whole = JSON.stringify(umlauts);
      expect(text(result)).toContain(`is ${whole.length} characters`);
      expect(text(result)).toContain(`(${Buffer.byteLength(whole)} bytes)`);
      expect(text(result)).toContain('`offset`/`limit`, counted in bytes');
    });

    it('counts the limit in characters: a result under it in characters and over it in bytes is handed over whole', async () => {
      const write = vi.fn(async (t: string) => ({ ref: 'r', bytes: Buffer.byteLength(t) }));
      const umlauts = { text: 'ä'.repeat(80) };
      const whole = JSON.stringify(umlauts);
      expect(whole.length).toBeLessThan(100);
      expect(Buffer.byteLength(whole)).toBeGreaterThan(100);
      expect(text(await dispatchToolCall(clientYielding([umlauts]), tool, {}, undefined, { park: { limit: 100, write } }))).toBe(whole);
      expect(write).not.toHaveBeenCalled();
    });

    it("parks a failure a transport reports with the service's whole error body, and the note follows as a block of its own", async () => {
      saved.length = 0;
      const body = 'the query matched too many rows. '.repeat(20);
      const failed = Object.assign(new Error('Request failed with status code 403'), { response: { status: 403, data: { error: body } } });
      const result = await dispatchToolCall(clientYielding([], failed), tool, {}, undefined, { park, accessFailureNote: async () => 'Check your credential.' });
      expect(result.isError).toBe(true);
      // The saved copy is the failure as it would have been answered, whole, and
      // nothing else: the note is not part of what the service said.
      expect(saved).toEqual([`The "read_file" tool failed: ${describeToolFailure(failed)}`]);
      expect(saved[0]).toContain(body);
      expect(text(result)).toContain('saved whole as `__tool_chain_spill__/r1.json`');
      expect(result.content.at(-1)).toEqual({ type: 'text', text: 'Check your credential.' });
      // One that fits is answered as before: one block, the note at its end.
      const small = Object.assign(new Error('Request failed with status code 403'), { response: { status: 403, data: { error: 'no' } } });
      const fits = await dispatchToolCall(clientYielding([], small), tool, {}, undefined, { park, accessFailureNote: async () => 'Check your credential.' });
      expect(fits.content).toHaveLength(1);
      expect(text(fits)).toMatch(/failed: .*no.* Check your credential\.$/);
    });

    it("keeps the service's `_meta` on a parked result", async () => {
      const failed = new DownstreamToolError({ content: [{ type: 'text', text: 'x'.repeat(300) }], isError: true, _meta: { requestId: 'abc' } });
      const result = await dispatchToolCall(clientYielding([], failed), tool, {}, undefined, { park });
      expect(text(result)).toContain('saved whole as');
      expect(result._meta).toEqual({ requestId: 'abc' });
    });
  });

  describe('a note for a failure a credential could explain', () => {
    const NOTE = 'Check what your credential may reach.';
    const lookup = vi.fn(async (): Promise<string | undefined> => NOTE);
    const failing = (error: Error) => dispatchToolCall(clientYielding([], error), tool, {}, undefined, { accessFailureNote: lookup });
    const text = (r: Awaited<ReturnType<typeof failing>>) => (r.content[0] as { text: string }).text;

    it("follows the service's own words on 401, 403 and 404, whether the status is stated or carried", async () => {
      for (const status of [401, 403, 404]) {
        const stated = text(await failing(new Error(`HTTP ${status} calling tool 'github.get_repo': Not Found`)));
        expect(stated).toBe(`The "read_file" tool failed: HTTP ${status} calling tool 'github.get_repo': Not Found ${NOTE}`);
        const carried = text(await failing(Object.assign(new Error('Not Found'), { status })));
        expect(carried).toBe(`The "read_file" tool failed: Not Found ${NOTE}`);
        // An axios-shaped failure carries the status one level down.
        const nested = text(await failing(Object.assign(new Error('Not Found'), { response: { status } })));
        expect(nested).toBe(`The "read_file" tool failed: Not Found ${NOTE}`);
      }
    });

    it('is not added to any other failure, nor looked up for one, nor when the surface gives none', async () => {
      lookup.mockClear();
      expect(text(await failing(new Error("HTTP 500 calling tool 'github.get_repo': Server Error")))).not.toContain(NOTE);
      expect(text(await failing(Object.assign(new Error('HTTP 404 Not Found'), { status: 502 })))).not.toContain(NOTE);
      expect(text(await failing(new Error('boom')))).not.toContain(NOTE);
      expect(lookup).not.toHaveBeenCalled();
      const none = await dispatchToolCall(clientYielding([], new Error('HTTP 404 Not Found')), tool, {});
      expect((none.content[0] as { text: string }).text).toBe('The "read_file" tool failed: HTTP 404 Not Found');
      // A tool with no personal credential: the lookup answers nothing, and nothing is added.
      lookup.mockResolvedValueOnce(undefined);
      expect(text(await failing(new Error('HTTP 404 Not Found')))).toBe('The "read_file" tool failed: HTTP 404 Not Found');
    });

    it('leaves the failure as it is when the lookup itself fails', async () => {
      lookup.mockRejectedValueOnce(new Error('catalog unavailable'));
      const result = await failing(new Error('HTTP 404 Not Found'));
      expect(result.isError).toBe(true);
      expect(text(result)).toBe('The "read_file" tool failed: HTTP 404 Not Found');
    });

    it("follows an MCP server's own failed answer as a block of its own, leaving that answer as sent", async () => {
      const answer = { content: [{ type: 'text', text: 'HTTP 403: you may not read this project' }], isError: true };
      const refused = await failing(new DownstreamToolError(answer));
      expect(refused.isError).toBe(true);
      expect(refused.content).toEqual([...answer.content, { type: 'text', text: NOTE }]);
      const other = await failing(new DownstreamToolError({ content: [{ type: 'text', text: 'The query is malformed.' }], isError: true }));
      expect(other.content).toEqual([{ type: 'text', text: 'The query is malformed.' }]);
    });
  });
});
