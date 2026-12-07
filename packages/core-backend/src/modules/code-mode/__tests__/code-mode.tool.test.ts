import { describe, expect, it, vi } from 'vitest';
import '@utcp/direct-call';
import { addFunctionToUtcpDirectCall } from '@utcp/direct-call';
import { CodeModeUtcpClient } from '@utcp/code-mode';
import type { ParkPort } from '@bevel-software/platform-mcp-core';

/**
 * `tools_info` containment of a THROWING name lookup. `findToolByName`
 * (mcp-core) throws on an ambiguous sanitized name — sanitization is lossy
 * (`a-b` and `a+b` both become `a_b`) — and one ambiguous entry in a batch
 * must cost that entry an error message, never the whole response. The
 * lookup is mocked at the module seam so the test pins THIS module's
 * per-name containment, not mcp-core's collision detection.
 */

vi.mock('../code-mode-names.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../code-mode-names.js')>();
  return {
    ...actual,
    findToolByName: vi.fn(async (_client: unknown, name: string) => {
      if (name === 'a_b.fetch') {
        // The REAL sentinel class — the containment branches on instanceof,
        // and a lookalike Error would test the wrong contract.
        throw new actual.AmbiguousToolNameError(
          'Tool name "a_b.fetch" is ambiguous: "a-b.fetch", "a+b.fetch" all sanitize to it. ' +
            'Call the tool by its exact UTCP name instead.',
        );
      }
      if (name === 'down.run') throw new Error('repository unavailable: ECONNREFUSED');
      if (name === 'solo.run') return { tool: { name: 'solo.run' }, utcpName: 'solo.run' };
      if (name === 'kb.read_file') {
        return {
          tool: {
            name: 'kb.read_file',
            description: 'Read a file.',
            inputs: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
          },
          utcpName: 'kb.read_file',
        };
      }
      return null;
    }),
  };
});

const { createToolsInfoTool } = await import('../code-mode.tool.js');

const client = {
  toolToTypeScriptInterface: (tool: { name: string; description?: string }) =>
    tool.description ? `/** ${tool.description} */ interface ${tool.name}` : `interface ${tool.name}`,
} as unknown as CodeModeUtcpClient;

type ToolsInfoResult = { interfaces: string; not_found: string[]; errors?: string[] };

async function run(toolNames: string[]): Promise<ToolsInfoResult> {
  const tool = createToolsInfoTool(client) as unknown as {
    execute: (input: { tool_names: string[] }) => Promise<ToolsInfoResult>;
  };
  return tool.execute({ tool_names: toolNames });
}

describe('tools_info', () => {
  it('answers every resolvable name even when one in the batch throws as ambiguous', async () => {
    const result = await run(['a_b.fetch', 'solo.run', 'nope']);
    expect(result.interfaces).toContain('interface solo.run');
    expect(result.not_found).toEqual(['nope']);
    expect(result.errors).toHaveLength(1);
    expect(result.errors?.[0]).toMatch(/^a_b\.fetch: .*ambiguous/);
  });

  it('omits the errors field entirely when every name resolves or misses cleanly', async () => {
    const result = await run(['solo.run', 'nope']);
    expect(result.interfaces).toBe('/** Call: solo.run({}) */ interface solo.run');
    expect(result.not_found).toEqual(['nope']);
    expect(result.errors).toBeUndefined();
  });

  it('shows each tool with its Call: line, as the chain description promises', async () => {
    const result = await run(['kb.read_file']);
    expect(result.interfaces).toBe('/** Call: kb.read_file({ query: "..." })\n\nRead a file. */ interface kb.read_file');
  });

  it('contains ONLY ambiguity — an outage rethrows instead of posing as partial success', async () => {
    await expect(run(['solo.run', 'down.run'])).rejects.toThrow(/repository unavailable/);
  });
});

/**
 * The in-process agent's `call_tool_chain` shares the MCP surfaces' image
 * policy: a chain result is stringified into the transcript, so an image read
 * inside it must come back as an omitted-image note — never inline base64.
 */
describe('call_tool_chain image scrub', () => {
  it('replaces a chained image sentinel with a note before serialization', async () => {
    const { createCallToolChainTool } = await import('../code-mode.tool.js');
    const sentinel = {
      kind: 'bevel/mcp-image@v1',
      data: 'QUJDREVG',
      mimeType: 'image/png',
      note: '[image: Files/logo.png — image/png, 6 bytes]',
    };
    const chainClient = {
      callToolChain: vi.fn(async () => ({ result: { pic: sentinel, ok: true }, logs: [] as string[] })),
    } as unknown as CodeModeUtcpClient;
    const spill = { write: vi.fn(async () => ({ ref: '__tmp__/tool-results/x.json', bytes: 1 })) };
    const tool = createCallToolChainTool(chainClient, spill, 'KNOWLEDGE_BASE') as unknown as {
      execute: (input: { code: string }) => Promise<unknown>;
    };
    const out = JSON.stringify(await tool.execute({ code: 'return 1' }));
    expect(out).not.toContain('QUJDREVG');
    expect(out).toContain('image_omitted');
    expect(out).toContain('Files/logo.png');
    expect(out).toContain('"ok":true');
    expect(spill.write).not.toHaveBeenCalled();
  });
});

/**
 * `call_tool_chain` promises a STRUCTURED answer for every outcome. The work
 * past the runner is still fallible — saving a large result writes to disk, and
 * `JSON.stringify` can meet a value it cannot serialize — and an exception
 * escaping `execute` reaches the agent as an unhandled tool failure, which is
 * the dropped call this ticket is about.
 */
describe('call_tool_chain when the result cannot be delivered', () => {
  async function runWith(park: ParkPort, result: unknown) {
    const { createCallToolChainTool } = await import('../code-mode.tool.js');
    const chainClient = {
      callToolChain: vi.fn(async () => ({ result, logs: ['[LOG] halfway'] as string[] })),
    } as unknown as CodeModeUtcpClient;
    const tool = createCallToolChainTool(chainClient, park, 'KNOWLEDGE_BASE') as unknown as {
      execute: (input: { code: string; max_output_size?: number }) => Promise<{
        success: boolean;
        error?: string;
        logs?: string[];
        result_ref?: string;
        message?: string;
      }>;
    };
    return tool.execute({ code: 'return 1', max_output_size: 1_000 });
  }

  it('saves a result too large to return and answers the ref and how to read it', async () => {
    const saved: string[] = [];
    const out = await runWith(
      { write: async (text) => (saved.push(text), { ref: '__tmp__/tool-results/x.json', bytes: text.length }) },
      'x'.repeat(2_000),
    );
    expect(out).toMatchObject({ success: true, truncated: true, result_ref: '__tmp__/tool-results/x.json' });
    expect(out.message).toContain('`__tmp__/tool-results/x.json` as `path`, any existing branch as `branch`');
    expect(JSON.parse(saved[0]!)).toEqual({ result: 'x'.repeat(2_000), logs: ['[LOG] halfway'] });
  });

  it('answers with the reason when the result cannot be saved', async () => {
    const out = await runWith(
      { write: vi.fn(async () => Promise.reject(new Error('ENOSPC: no space left on device'))) },
      'x'.repeat(2_000),
    );
    expect(out.success).toBe(false);
    expect(out.error).toContain('ENOSPC');
    // The chain itself ran, so its logs are the only trace of the work left.
    expect(out.logs).toEqual(['[LOG] halfway']);
  });

  it('answers with the reason when the chain\'s value cannot be serialized', async () => {
    // A BigInt, not a cycle: `omitImagePayloads` already replaces a cycle with
    // `"[Circular]"`, so a cyclic result serializes fine and is not this case.
    const out = await runWith({ write: vi.fn(async () => ({ ref: 'r', bytes: 1 })) }, { n: 1n });
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/could not be returned/);
    expect(out.error).toMatch(/BigInt/);
  });
});

describe('call_tool_chain when the chain fails', () => {
  async function runWith(chainClient: CodeModeUtcpClient, code: string) {
    const { createCallToolChainTool } = await import('../code-mode.tool.js');
    const tool = createCallToolChainTool(chainClient, { write: vi.fn() } as never, 'KNOWLEDGE_BASE') as unknown as {
      execute: (input: { code: string }) => Promise<{ success: boolean; error?: string; result?: unknown }>;
    };
    return tool.execute({ code });
  }

  /** A real runner whose `KNOWLEDGE_BASE` namespace exists and serves a live tool. */
  async function realRunnerWithKnowledgeBase(): Promise<CodeModeUtcpClient> {
    addFunctionToUtcpDirectCall('kb_manual', async () => ({
      utcp_version: '1.0.0',
      manual_version: '1.0.0',
      tools: [
        {
          name: 'read_file',
          description: 'A live tool, so the namespace is a real object.',
          inputs: { type: 'object', properties: { path: { type: 'string' } } },
          outputs: { type: 'object', properties: {} },
          tool_call_template: { call_template_type: 'direct-call', callable_name: 'kb_read_file' },
        },
      ],
    }));
    addFunctionToUtcpDirectCall('kb_read_file', async () => ({ content: '' }));
    const client = await CodeModeUtcpClient.create(process.cwd(), null);
    const registered = await client.registerManual({
      name: 'KNOWLEDGE_BASE',
      call_template_type: 'direct-call',
      callable_name: 'kb_manual',
    } as never);
    expect(registered.success).toBe(true);
    return client;
  }

  it('names the tool a real runner could not find', async () => {
    const client = await realRunnerWithKnowledgeBase();
    try {
      const out = await runWith(client, 'return KNOWLEDGE_BASE.no_such_tool({})');
      expect(out.success).toBe(false);
      expect(JSON.stringify(out)).toContain('no_such_tool');
    } finally {
      await client.close();
    }
  });

  it('answers a thrown failure with its own message', async () => {
    const chainClient = { callToolChain: vi.fn(async () => { throw new Error('boom'); }) } as unknown as CodeModeUtcpClient;
    expect((await runWith(chainClient, 'return KNOWLEDGE_BASE.read_file({})')).error).toBe('boom');
  });
});

/**
 * The in-process agent is handed this tool directly, so its schema is where
 * that agent learns that `timeout` also bounds every tool call made inside the
 * chain. Asserted literally, so a reverted description fails here.
 */
describe('call_tool_chain timeout parameter', () => {
  it('says it bounds the whole chain and every tool call inside it', async () => {
    const { createCallToolChainTool } = await import('../code-mode.tool.js');
    const tool = createCallToolChainTool({} as CodeModeUtcpClient, { write: vi.fn() } as never, 'KNOWLEDGE_BASE') as unknown as {
      inputSchema: { shape: { timeout: { description?: string } } };
    };
    expect(tool.inputSchema.shape.timeout.description).toBe(
      'Timeout in ms for the whole chain, every tool call inside it included (default 30000, max 120000).',
    );
  });
});
