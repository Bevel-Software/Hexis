import { describe, expect, it } from 'vitest';
import { declaresWrite, ToolRegistry, type UtcpTool } from '../index.js';

function fakeTool(name: string): UtcpTool {
  return {
    name,
    description: `the ${name} tool`,
    inputs: { type: 'object', properties: {} },
    outputs: { type: 'object', properties: {} },
    tags: [],
    tool_call_template: { call_template_type: 'http' } as never,
  } as UtcpTool;
}

describe('ToolRegistry', () => {
  it('keeps external and internal catalogs separate', async () => {
    const r = new ToolRegistry();
    r.registerExternalTool(fakeTool('ask'));
    r.registerInternalTool(fakeTool('commit_change'));
    expect((await r.listExternal()).map((t) => t.name)).toEqual(['ask']);
    expect((await r.listInternal()).map((t) => t.name)).toEqual(['commit_change']);
  });

  it('a `both` tool registers into both catalogs', async () => {
    const r = new ToolRegistry();
    const t = fakeTool('list_branches');
    r.registerExternalTool(t);
    r.registerInternalTool(t);
    expect((await r.listExternal()).map((x) => x.name)).toContain('list_branches');
    expect((await r.listInternal()).map((x) => x.name)).toContain('list_branches');
  });

  it('resolves a ToolProvider lazily and appends it after static tools', async () => {
    const r = new ToolRegistry();
    r.registerExternalTool(fakeTool('ask'));
    r.registerExternalTool(() => fakeTool('list_skills'));
    expect((await r.listExternal()).map((t) => t.name)).toEqual(['ask', 'list_skills']);
  });

  it('resolves an async (Promise-returning) ToolProvider', async () => {
    const r = new ToolRegistry();
    r.registerExternalTool(async () => fakeTool('list_skills'));
    expect((await r.listExternal()).map((t) => t.name)).toEqual(['list_skills']);
  });

  it('passes the ToolManualContext through to providers', async () => {
    const r = new ToolRegistry();
    let received: { userEmail?: string } | undefined;
    r.registerExternalTool((ctx) => {
      received = ctx;
      return fakeTool('list_skills');
    });
    await r.listExternal({ userEmail: 'a@b.eu' });
    expect(received).toEqual({ userEmail: 'a@b.eu' });
  });

  it('throws on a duplicate name within a surface, but not across surfaces', () => {
    const r = new ToolRegistry();
    r.registerExternalTool(fakeTool('ask'));
    expect(() => r.registerExternalTool(fakeTool('ask'))).toThrow(/Duplicate external/);
    expect(() => r.registerInternalTool(fakeTool('ask'))).not.toThrow();
  });
});

describe('declaresWrite', () => {
  it('is the `write` tag, and nothing else', () => {
    expect(declaresWrite({ tags: ['write'] })).toBe(true);
    expect(declaresWrite({ tags: ['read-only', 'files'] })).toBe(false);
    expect(declaresWrite({ tags: [] })).toBe(false);
  });
});

describe('a listing hands out copies', () => {
  const tool = (name: string): UtcpTool =>
    ({
      name,
      description: `the ${name} tool`,
      tags: ['workspace'],
      inputs: { type: 'object', properties: { path: { type: 'string' } } },
    }) as unknown as UtcpTool;

  /** What a per-request caller does to a listed tool: a prefix, a tag pushed on, a schema property added. */
  const mutate = (t: UtcpTool): void => {
    t.description = `prefixed for one caller. ${t.description}`;
    t.tags!.push('read-only');
    (t.inputs as { properties: Record<string, unknown> }).properties.extra = { type: 'string' };
  };

  const expectPristine = (t: UtcpTool | undefined, name: string): void => {
    expect(t!.description).toBe(`the ${name} tool`);
    expect(t!.tags).toEqual(['workspace']);
    expect(Object.keys((t!.inputs as { properties: Record<string, unknown> }).properties)).toEqual(['path']);
  };

  it('keeps what a caller does to a listed tool, nested data included, out of later listings and off the other surface', async () => {
    const registry = new ToolRegistry();
    const shared = tool('read_file');
    registry.registerExternalTool(shared);
    registry.registerInternalTool(shared);
    // A provider that hands out the SAME object on every call, on both surfaces.
    const provided = tool('provided');
    registry.registerExternalTool(async () => provided);
    registry.registerInternalTool(async () => provided);
    const listedOnce = tool('listed');
    registry.registerInternalTools(async () => [listedOnce]);

    // Mutate every tool of one listing of each surface.
    for (const t of [...(await registry.listExternal()), ...(await registry.listInternal())]) mutate(t);

    for (const again of [await registry.listExternal(), await registry.listInternal()]) {
      for (const name of ['read_file', 'provided']) expectPristine(again.find((t) => t.name === name), name);
    }
    expectPristine((await registry.listInternal()).find((t) => t.name === 'listed'), 'listed');
    expectPristine(shared, 'read_file');
    expectPristine(provided, 'provided');
    expectPristine(listedOnce, 'listed');
    // Two listings never hand out the same object.
    expect((await registry.listExternal())[0]).not.toBe((await registry.listExternal())[0]);
  });
});
