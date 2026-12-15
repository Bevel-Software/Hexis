import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import express from 'express';
import type { Server as HttpServer } from 'node:http';

import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, openMigratedScratchDb } from '../../../__tests__/pg-scratch.js';
import type { Database } from '../../database/index.js';
import { externalApiKeys, users } from '../../database/core-schema.js';
import { AgentAuditService } from '../../audit/agent-audit.service.js';
import { createAuditRoutes } from '../../audit/audit.routes.js';
import { createMcpRoutes } from '../mcp.routes.js';
import type { IExternalApiKeyService } from '../../tool-auth/index.js';
import { McpService } from '../mcp.service.js';
import { fakeParkedResults } from '../../../__tests__/parked-results.js';
import { createManualRoutes, ToolRegistry } from '../../tool-registry/index.js';
import { toolDef } from '../../tool-helpers/index.js';

/**
 * The harness a call through the MCP route is recorded under, crossed with
 * the Audit read API on a real Postgres: a tool call of a connection key that
 * carries `X-Bevel-Client` (what the local proxy sends) records the event
 * with that client, and the Audit API returns it as `client { name, version }`
 * on the key's events. The route-only suite (`mcp.routes.client.test.ts`)
 * stops at the caller the route hands on; a double cannot say whether the
 * recorder, the store and the read API agree, so this crosses the real ones.
 */

const KEY_HEADER = 'claude-code/2.1.3';

/** A key principal needs a person and a key row behind it (agent_events.key_id is an FK). */
async function seedKey(db: Database): Promise<{ userId: string; keyId: string }> {
  const [user] = await db
    .insert(users)
    .values({ email: 'ada@example.com', emailBidx: 'ada@example.com', name: 'Ada' })
    .returning({ id: users.id });
  const [key] = await db
    .insert(externalApiKeys)
    .values({ userId: user!.id, tokenHash: `hash-${randomBytes(8).toString('hex')}`, label: 'CI pipeline' })
    .returning({ id: externalApiKeys.id });
  return { userId: user!.id, keyId: key!.id };
}

describe.skipIf(!PG_ADMIN_URL)('POST /mcp records the harness a key names, read back through the Audit API', () => {
  let db: Database;
  let closeDb: () => Promise<void>;
  let keyId: string;
  let userId = '';
  let baseUrl = '';
  let server: HttpServer | undefined;
  let loopbackServer: HttpServer | undefined;

  beforeAll(async () => {
    ({ db, close: closeDb } = await openMigratedScratchDb('hexis_mcp_client'));
    ({ keyId, userId } = await seedKey(db));

    // The tool surface the call dispatches against: one `ask` tool, answered
    // by the loopback app the service tests mount too.
    const registry = new ToolRegistry();
    registry.registerExternalTool(
      toolDef({
        name: 'ask',
        description: 'echo the prompt',
        path: '/api/agent/tools/ask',
        inputs: {
          type: 'object',
          properties: { prompt: { type: 'string' } },
          required: ['prompt'],
        },
      }),
    );
    const loopback = express();
    loopback.use(express.json());
    loopback.post('/api/agent/tools/ask', (req, res) => {
      const b = (req.body ?? {}) as { prompt?: string };
      res.json({ text: `echo: ${b.prompt}` });
    });
    loopback.use('/api', createManualRoutes(registry, (_req, _res, next) => next()));
    loopbackServer = await new Promise<HttpServer>((resolve) => {
      const s = loopback.listen(0, '127.0.0.1', () => resolve(s));
    });
    const loopbackBase = `http://127.0.0.1:${(loopbackServer.address() as { port: number }).port}`;

    // The recorder and the last-client store are the same real service the
    // read API reads, so the assertions cross the whole path. The key reads
    // stay stubbed: the key service is tool-auth's to define, and this file
    // exercises the audit side of the key.
    const keys = {
      listForUser: async () => [],
      listForDeployment: async () => [],
      ownerOf: async (id: string) => (id === keyId ? userId : null),
    } as unknown as IExternalApiKeyService;
    const audit = new AgentAuditService(db, keys, () => null);

    const mcp = new McpService(
      {
        loopbackBaseUrl: loopbackBase,
        manualName: 'KNOWLEDGE_BASE',
        parkedResults: fakeParkedResults,
        publicFrontendUrl: 'http://localhost:5173',
      },
      undefined, // secretsVault — the dispatch credential check is skipped when absent
      undefined, // toolManuals
      undefined, // internalTokens
      undefined, // revokeOAuthAccess
      audit, // the recorder every attributable call lands in
      undefined, // mcpApps
      audit, // the last-client store
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- stubs in every position this file does not exercise
    const stub = {} as any;
    const passThrough = (_req: unknown, _res: unknown, next: () => void) => next();
    const app = express();
    app.use(express.json());
    // The auth the real middleware resolves for a `bevel_…` bearer: the
    // person, the key id, the credential kind.
    app.use((req, _res, next) => {
      req.userId = userId;
      req.externalApiKeyId = keyId;
      req.mcpCallerKind = 'key';
      next();
    });
    app.use(
      '/api',
      // The audit service also serves the key list's "last used" read: one
      // service plays both roles here, as it does in the composed server.
      createMcpRoutes(mcp, keys as never, passThrough, passThrough, stub, stub, stub, '', audit as never),
    );
    app.use('/api', createAuditRoutes(audit, keys as never, { isAdmin: async () => false } as never));
    server = await new Promise<HttpServer>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }, PG_TEST_TIMEOUT);

  afterAll(async () => {
    for (const opened of [server, loopbackServer]) {
      if (!opened) continue;
      opened.closeAllConnections?.();
      await new Promise<void>((resolve) => opened.close(() => resolve()));
    }
    await closeDb?.();
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it(
    'records the header client on the key call, and the Audit API returns it',
    async () => {
      const call = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'ask', arguments: { prompt: 'hello' } },
      };
      const res = await fetch(`${baseUrl}/api/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'x-bevel-client': KEY_HEADER,
        },
        body: JSON.stringify(call),
      });
      expect(res.status).toBe(200);

      // The recording is fire-and-forget by contract, so the read waits for
      // the row to land rather than assuming it is there after the answer.
      const read = async (): Promise<{ name: string; version: string } | null> => {
        const events = await fetch(`${baseUrl}/api/audit/principals/key/${keyId}/events`);
        // Fail on the status first: a 404 or 500 must not surface as a
        // TypeError from parsing a body that holds no events.
        expect(events.status).toBe(200);
        const body = (await events.json()) as {
          events: Array<{ name: string; client: { name: string; version: string } | null }>;
        };
        return body.events.find((e) => e.name === 'ask')?.client ?? null;
      };
      let client: { name: string; version: string } | null = null;
      for (let waited = 0; waited < 5_000; waited += 50) {
        client = await read();
        if (client) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(client).toEqual({ name: 'claude-code', version: '2.1.3' });
    },
    PG_TEST_TIMEOUT,
  );
});
