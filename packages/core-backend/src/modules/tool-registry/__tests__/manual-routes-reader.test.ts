import type { Server as HttpServer } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createExternalManualReader, createManualRoutes, type IToolRegistry } from '../index.js';
import { ConnectionScope } from '../../agent-scope/index.js';

/** One tool of the catalog, as the registry holds it. */
function tool(name: string, description: string): Record<string, unknown> {
  return {
    name,
    description,
    inputs: { type: 'object', properties: { path: { type: 'string' } } },
    outputs: { type: 'object', properties: {} },
    tags: [],
    tool_call_template: {
      call_template_type: 'http',
      http_method: 'POST',
      url: `\${API_URL}/agent/tools/${name}`,
      content_type: 'application/json',
    },
  };
}

/**
 * Every agent that connects asks for the manual, and validating it walks
 * every tool's schema. A catalog is validated once and that manual is handed
 * to every caller it is the catalog of; a different catalog is another manual.
 */
describe('createExternalManualReader', () => {
  /** A registry whose catalog the test sets, built anew on every listing as a provider builds it. */
  function registryOf(catalog: { tools: Array<Record<string, unknown>> }): IToolRegistry {
    return { listExternal: async () => structuredClone(catalog.tools) } as unknown as IToolRegistry;
  }

  it('hands every caller of one catalog the manual it validated once, and reads a changed catalog afresh', async () => {
    const catalog = { tools: [tool('read_file', 'Read a file.'), tool('grep', 'Search.')] };
    const read = createExternalManualReader(registryOf(catalog));

    const first = await read({ userId: 'ada' });
    const second = await read({ userId: 'grace' });
    // The very same manual: the second caller's catalog was not validated again.
    expect(second).toBe(first);
    expect((first as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(['read_file', 'grep']);

    // A catalog that changed is another manual, at once: nothing is waited out.
    catalog.tools = [tool('read_file', 'Read a file, or part of one.'), tool('grep', 'Search.')];
    const changed = await read({ userId: 'ada' });
    expect(changed).not.toBe(first);
    expect((changed as { tools: Array<{ description: string }> }).tools[0]!.description).toBe('Read a file, or part of one.');

    // And back: the first manual is still the one for the first catalog.
    catalog.tools = [tool('read_file', 'Read a file.'), tool('grep', 'Search.')];
    expect(await read({ userId: 'ada' })).toBe(first);
  });

  it('hands out a manual no caller can change for the others', async () => {
    const read = createExternalManualReader(registryOf({ tools: [tool('read_file', 'Read a file.')] }));
    const manual = (await read({ userId: 'ada' })) as { tools: Array<{ description: string }> };
    expect(() => {
      manual.tools[0]!.description = 'changed by one caller';
    }).toThrow(TypeError);
    expect(((await read({ userId: 'grace' })) as typeof manual).tools[0]!.description).toBe('Read a file.');
  });

  it('still refuses a catalog that is not a valid manual, every time it is asked', async () => {
    const read = createExternalManualReader(registryOf({ tools: [{ description: 'a tool with no name' }] }));
    await expect(read({ userId: 'ada' })).rejects.toThrow();
    await expect(read({ userId: 'ada' })).rejects.toThrow();
  });
});

/**
 * `GET /agent/utcp` answers with the reader it is handed: the composition root
 * hands the route the reader it also gives the hosted MCP endpoint, so the two
 * answer from one reader.
 */
describe('createManualRoutes', () => {
  let server: HttpServer | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  it('answers GET /agent/utcp with the reader it is handed, for the caller its auth resolved', async () => {
    const asked: unknown[] = [];
    const manual = { utcp_version: '1.1.0', manual_version: '1.0.0', tools: [{ name: 'from-the-shared-reader' }] };
    const connection = ConnectionScope.asBot({ path: 'a@agent.hexis', name: 'a' }, null, 'bot-a');
    const reader = async (caller: { userId?: string | null; connection?: ConnectionScope }) => {
      asked.push(caller);
      return manual as never;
    };
    // A registry the route never asks: the handed reader is the only source.
    const registry = {} as IToolRegistry;
    const app = express();
    app.use(
      createManualRoutes(
        registry,
        (req, _res, next) => {
          req.toolAuth = { source: 'external', scope: 'read', userId: 'ada', connection };
          next();
        },
        undefined,
        undefined,
        reader,
      ),
    );
    server = await new Promise<HttpServer>((res) => {
      const s = app.listen(0, () => res(s));
    });
    const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/agent/utcp`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(manual);
    expect(asked).toEqual([{ userId: 'ada', connection }]);
  });
});
