import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
// The real disk, and the service wired over it, come from the composition-root
// fixtures, as production wires them: this suite constructs no implementation
// from its file, its own module's included.
import { realDisk } from '../../../__tests__/real-disk.js';
import { realToolManualService, type McpAuthDiscoveryPort } from '../../../__tests__/tool-manuals.js';

/** The one disk, as production wires it: the service and its discovery read the same one. */
const disk = realDisk();
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_BRANCH } from '@bevel-software/platform-shared';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { WorkspaceService } from '../../workspace/index.js';
import type { IAccessControl } from '../../access/index.js';
import { testKbContext } from '../../../__tests__/kb-context.js';

const KB_DIR = 'knowledge-base';
const wsId = workspaceIdForBranch(DEFAULT_BRANCH);

const BARE_MCP_TOOL = JSON.stringify({
  name: 'notion',
  type: 'mcp',
  url: 'https://mcp.example.com/mcp',
});

const KEYED_MCP_TOOL = JSON.stringify({
  name: 'jira',
  type: 'mcp',
  url: 'https://mcp.jira.example.com/mcp',
  headers: { Authorization: 'Bearer ${JIRA_KEY}' },
});

const OAUTH_PROVIDER = {
  authorizationUrl: 'https://auth.example.com/authorize',
  tokenUrl: 'https://auth.example.com/token',
  clientId: 'dcr-client-1',
  scopes: ['mcp.read'],
};

describe('ToolManualService — MCP OAuth auto-discovery decoration', () => {
  let root: string;

  const workspaceService = {
    getOrCreateForBranch: async () => ({ id: wsId }),
    getWorkspacePath: async (id: string) => join(root, id),
  } as unknown as WorkspaceService;

  const allowAll: IAccessControl = {
    canRead: async () => true,
    canReadBatch: async (_w: string, _e: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
  } as unknown as IAccessControl;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tools-oauth-'));
    const toolsDir = join(root, wsId, KB_DIR, 'Plugins');
    await mkdir(toolsDir, { recursive: true });
    await writeFile(join(toolsDir, 'notion.tool'), BARE_MCP_TOOL);
    await writeFile(join(toolsDir, 'jira.tool'), KEYED_MCP_TOOL);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function svcWith(discovery: McpAuthDiscoveryPort) {
    return realToolManualService(
      { workspaceService, accessControl: allowAll, kb: testKbContext({ kbDirName: KB_DIR }), disk },
      discovery,
    );
  }

  test('a bare mcp tool whose server demands OAuth gains the synthetic sign-in var + header', async () => {
    const discovery: McpAuthDiscoveryPort = {
      statusFor: vi.fn(async () => ({ status: 'oauth' as const, provider: OAUTH_PROVIDER })),
    };
    const svc = svcWith(discovery);

    // The synthetic variable is user-scoped + oauth-backed, so /connect and the
    // MCP proxy's readiness checks pick it up with no further wiring.
    const manuals = await svc.listAccessible('user@example.com');
    const notion = manuals.find((m) => m.name === 'notion')!;
    expect(notion.variables).toEqual([
      expect.objectContaining({
        name: 'MCP_OAUTH',
        scope: 'user',
        oauth: expect.objectContaining({ clientId: 'dcr-client-1' }),
      }),
    ]);

    const keys = await svc.userScopedKeysForManual('notion');
    expect(keys).toEqual([
      expect.objectContaining({ key: 'notion_MCP_OAUTH', oauth: true }),
    ]);
    await expect(svc.scopeOfVariable('notion_MCP_OAUTH')).resolves.toBe('user');

    // The served call template carries the header the variable loader will fill.
    const templates = await svc.toManualCallTemplates('user@example.com');
    const notionTemplate = templates.find((t) => t.name === 'notion') as
      | { config: { mcpServers: Record<string, { headers: Record<string, string> }> } }
      | undefined;
    expect(notionTemplate?.config.mcpServers.notion?.headers).toEqual({
      Authorization: 'Bearer ${MCP_OAUTH}',
    });
  });

  test('explicitly-configured auth wins: a tool with its own Authorization header is never probed', async () => {
    const statusFor = vi.fn(async () => ({ status: 'oauth' as const, provider: OAUTH_PROVIDER }));
    const svc = svcWith({ statusFor });

    await svc.listAccessible('user@example.com');

    expect(statusFor).toHaveBeenCalledTimes(1);
    expect(statusFor).toHaveBeenCalledWith('notion', 'https://mcp.example.com/mcp'); // never 'jira'
    const manuals = await svc.listAccessible('user@example.com');
    const jira = manuals.find((m) => m.name === 'jira')!;
    // No synthetic sign-in — but its referenced key still auto-surfaces as an admin var.
    expect(jira.variables).toEqual([{ name: 'JIRA_KEY', scope: 'admin' }]);
  });

  test('referenced-but-undeclared ${VAR}s are auto-surfaced as admin keys (any tool type)', async () => {
    const toolsDir = join(root, wsId, KB_DIR, 'Plugins');
    await writeFile(
      join(toolsDir, 'billing.tool'),
      JSON.stringify({
        name: 'billing',
        type: 'http',
        url: 'https://api.example.com/utcp',
        headers: { Authorization: 'Bearer ${BILLING_KEY}' },
      }),
    );
    await writeFile(
      join(toolsDir, 'weather.tool'),
      JSON.stringify({
        name: 'weather',
        type: 'inline',
        // Declared user var + an extra undeclared ref in the embedded tool.
        variables: [{ name: 'WEATHER_KEY', scope: 'user' }],
        tools: [
          {
            name: 'forecast',
            description: 'forecast',
            inputs: { type: 'object', properties: {} },
            outputs: { type: 'object', properties: {} },
            tool_call_template: {
              call_template_type: 'http',
              http_method: 'GET',
              url: 'https://api.example.com/forecast?region=${REGION}',
              headers: { Authorization: 'Bearer ${WEATHER_KEY}' },
            },
          },
        ],
      }),
    );
    const svc = svcWith({ statusFor: async () => ({ status: 'open' as const }) });

    const manuals = await svc.listAccessible('user@example.com');
    const billing = manuals.find((m) => m.name === 'billing')!;
    expect(billing.variables).toEqual([{ name: 'BILLING_KEY', scope: 'admin' }]);

    const weather = manuals.find((m) => m.name === 'weather')!;
    // The declared entry keeps its metadata; only the genuinely-undeclared ref
    // is added, and never the proxy-seeded API_URL / CONNECTION_KEY.
    expect(weather.variables).toEqual([
      expect.objectContaining({ name: 'WEATHER_KEY', scope: 'user' }),
      { name: 'REGION', scope: 'admin' },
    ]);
    // Scope resolution matches: undeclared → admin, declared → as written.
    await expect(svc.scopeOfVariable('billing_BILLING_KEY')).resolves.toBe('admin');
    await expect(svc.scopeOfVariable('weather_WEATHER_KEY')).resolves.toBe('user');
  });

  test('setup requirement is recorded per discovery outcome (open / oauth / oauth-manual)', async () => {
    const oauthSvc = svcWith({ statusFor: async () => ({ status: 'oauth' as const, provider: OAUTH_PROVIDER }) });
    const oauth = (await oauthSvc.listAccessible('user@example.com')).find((m) => m.name === 'notion')!;
    expect(oauth.setup).toEqual({ kind: 'oauth-auto' });

    const openSvc = svcWith({ statusFor: async () => ({ status: 'open' as const }) });
    const open = (await openSvc.listAccessible('user@example.com')).find((m) => m.name === 'notion')!;
    expect(open.setup).toEqual({ kind: 'open' });

    // The `unsupported` case (e.g. Google — no dynamic client registration) is
    // the one that must reach the admin UI rather than only the server logs.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const manualSvc = svcWith({
      statusFor: async () => ({ status: 'unsupported' as const, reason: 'no dynamic client registration' }),
    });
    const manual = (await manualSvc.listAccessible('user@example.com')).find((m) => m.name === 'notion')!;
    expect(manual.setup).toEqual({ kind: 'oauth-manual', reason: 'no dynamic client registration' });
    // Still bare — the admin declares the provider; we don't inject a sign-in var.
    expect(manual.variables ?? []).toEqual([]);
    warn.mockRestore();
  });

  test('an open server leaves the tool untouched; a discovery failure never breaks the catalog', async () => {
    const openSvc = svcWith({ statusFor: async () => ({ status: 'open' as const }) });
    const open = await openSvc.listAccessible('user@example.com');
    expect(open.find((m) => m.name === 'notion')!.variables ?? []).toEqual([]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const throwingSvc = svcWith({
      statusFor: async () => {
        throw new Error('network exploded');
      },
    });
    const survived = await throwingSvc.listAccessible('user@example.com');
    expect(survived.map((m) => m.name).sort()).toEqual(['jira', 'notion']);
    warn.mockRestore();
  });

  /** An mcp.json server whose plugin.json declares a sign-in by client id alone. */
  async function writeDeclaredServer(oauth: Record<string, unknown>) {
    const pluginDir = join(root, wsId, KB_DIR, 'Plugins', 'GTM');
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, 'mcp.json'),
      JSON.stringify({ mcpServers: { hubspot: { type: 'streamable-http', url: 'https://mcp.hubspot.example/mcp' } } }),
    );
    await writeFile(
      join(pluginDir, 'plugin.json'),
      JSON.stringify({
        name: 'gtm',
        extensions: {
          'software.bevel.hexis': {
            mcpServers: {
              hubspot: {
                headers: { Authorization: 'Bearer ${HUBSPOT_TOKEN}' },
                variables: [{ name: 'HUBSPOT_TOKEN', scope: 'user', oauth }],
              },
            },
          },
        },
      }),
    );
  }

  test('a declared client id without endpoints is completed from the server metadata; a miss lands in setup.reason', async () => {
    await writeDeclaredServer({ clientId: 'owner-app' });
    const statusFor = vi.fn(async () => ({ status: 'open' as const }));
    const providerForDeclaredClient = vi.fn(async () => ({
      status: 'oauth' as const,
      provider: {
        authorizationUrl: 'https://auth.hubspot.example/authorize',
        tokenUrl: 'https://auth.hubspot.example/token',
        clientId: 'owner-app',
        pkce: true,
        resource: 'https://mcp.hubspot.example/mcp',
      },
    }));
    const svc = svcWith({ statusFor, providerForDeclaredClient });
    const hubspot = (await svc.listAccessible('user@example.com')).find((m) => m.name === 'hubspot')!;
    // Explicit wins: a declared server is never probed for registration…
    expect(statusFor).not.toHaveBeenCalledWith('hubspot', expect.anything());
    expect(providerForDeclaredClient).toHaveBeenCalledWith('hubspot', 'https://mcp.hubspot.example/mcp', 'owner-app');
    // …its declaration is completed in place — an owner-registered sign-in
    // with nothing left to explain, so no `reason`.
    expect(hubspot.setup).toEqual({ kind: 'oauth-manual' });
    expect(hubspot.variables?.[0].oauth).toEqual({
      clientId: 'owner-app',
      authorizationUrl: 'https://auth.hubspot.example/authorize',
      tokenUrl: 'https://auth.hubspot.example/token',
      resource: 'https://mcp.hubspot.example/mcp',
    });

    // When the metadata can't be had, the declaration stays incomplete and the
    // reason travels with the tool — to the UI banner and to `list_tool_setup`.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const missing = svcWith({
      statusFor,
      providerForDeclaredClient: async () => ({
        status: 'unsupported' as const,
        reason: 'no authorization-server metadata at https://mcp.hubspot.example',
      }),
    });
    const stuck = (await missing.listAccessible('user@example.com')).find((m) => m.name === 'hubspot')!;
    expect(stuck.setup).toEqual({
      kind: 'oauth-manual',
      reason: 'no authorization-server metadata at https://mcp.hubspot.example',
    });
    expect(stuck.variables?.[0].oauth).toEqual({ clientId: 'owner-app' });
    // A port without the declared-client path says so rather than pretending.
    const legacy = svcWith({ statusFor });
    const unsupported = (await legacy.listAccessible('user@example.com')).find((m) => m.name === 'hubspot')!;
    expect(unsupported.setup?.reason).toContain('discovery is unavailable');
    warn.mockRestore();
  });

  test('a fully declared sign-in is oauth-manual with no reason, and is never probed', async () => {
    await writeDeclaredServer({
      clientId: 'owner-app',
      authorizationUrl: 'https://auth.hubspot.example/authorize',
      tokenUrl: 'https://auth.hubspot.example/token',
      pkce: false,
    });
    const statusFor = vi.fn(async () => ({ status: 'open' as const }));
    const providerForDeclaredClient = vi.fn();
    const svc = svcWith({ statusFor, providerForDeclaredClient });
    const hubspot = (await svc.listAccessible('user@example.com')).find((m) => m.name === 'hubspot')!;
    expect(hubspot.setup).toEqual({ kind: 'oauth-manual' });
    expect(providerForDeclaredClient).not.toHaveBeenCalled();
    expect(statusFor).not.toHaveBeenCalledWith('hubspot', expect.anything());
    // The declaration is carried verbatim, opt-out included.
    expect(hubspot.variables?.[0].oauth).toMatchObject({ clientId: 'owner-app', pkce: false });
  });

  describe('liveDeclaration — what a sign-in start reads', () => {
    const HUBSPOT_ENDPOINTS = {
      authorizationUrl: 'https://auth.hubspot.example/authorize',
      tokenUrl: 'https://auth.hubspot.example/token',
    };

    test('reads the file as it is now, not the catalog the last scan cached', async () => {
      await writeDeclaredServer({ clientId: 'client-A', ...HUBSPOT_ENDPOINTS });
      const svc = svcWith({ statusFor: vi.fn(async () => ({ status: 'open' as const })) });
      // The catalog is scanned and cached under client A…
      const cached = (await svc.listAccessible('user@example.com')).find((m) => m.name === 'hubspot')!;
      expect(cached.variables?.[0].oauth?.clientId).toBe('client-A');

      // …the file is edited, and nothing invalidates the catalog.
      await writeDeclaredServer({ clientId: 'client-B', ...HUBSPOT_ENDPOINTS, scopes: ['crm.read'] });
      const stale = (await svc.listAccessible('user@example.com')).find((m) => m.name === 'hubspot')!;
      expect(stale.variables?.[0].oauth?.clientId).toBe('client-A');

      const live = await svc.liveDeclaration('user@example.com', 'hubspot', 'HUBSPOT_TOKEN');
      expect(live?.manual?.name).toBe('hubspot');
      expect(live?.variable?.oauth).toEqual({ clientId: 'client-B', ...HUBSPOT_ENDPOINTS, scopes: ['crm.read'] });
    });

    test('a .tool file is read afresh the same way', async () => {
      const toolsDir = join(root, wsId, KB_DIR, 'Plugins');
      const write = (clientId: string) =>
        writeFile(
          join(toolsDir, 'crm.tool'),
          JSON.stringify({
            name: 'crm',
            type: 'http',
            url: 'https://api.crm.example/openapi.json',
            variables: [{ name: 'SIGNIN', scope: 'user', oauth: { clientId, ...HUBSPOT_ENDPOINTS } }],
          }),
        );
      await write('client-A');
      const svc = svcWith({ statusFor: vi.fn(async () => ({ status: 'open' as const })) });
      await svc.listAccessible('user@example.com');
      await write('client-B');
      const live = await svc.liveDeclaration('user@example.com', 'crm', 'SIGNIN');
      expect(live?.variable?.oauth?.clientId).toBe('client-B');
    });

    test('completes a client-id-only declaration from the server metadata, or carries the discovery reason', async () => {
      await writeDeclaredServer({ clientId: 'owner-app' });
      const statusFor = vi.fn(async () => ({ status: 'open' as const }));
      const providerForDeclaredClient = vi.fn(async () => ({
        status: 'oauth' as const,
        provider: { ...HUBSPOT_ENDPOINTS, clientId: 'owner-app', pkce: true, resource: 'https://mcp.hubspot.example/mcp' },
      }));
      const live = await svcWith({ statusFor, providerForDeclaredClient }).liveDeclaration(
        'user@example.com',
        'hubspot',
        'HUBSPOT_TOKEN',
      );
      expect(live?.variable?.oauth).toEqual({
        clientId: 'owner-app',
        ...HUBSPOT_ENDPOINTS,
        resource: 'https://mcp.hubspot.example/mcp',
      });
      // Never a zero-config probe or registration for a declared sign-in.
      expect(statusFor).not.toHaveBeenCalled();

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const stuck = await svcWith({
        statusFor,
        providerForDeclaredClient: async () => ({ status: 'unsupported' as const, reason: 'no authorization-server metadata' }),
      }).liveDeclaration('user@example.com', 'hubspot', 'HUBSPOT_TOKEN');
      expect(stuck?.variable?.oauth).toEqual({ clientId: 'owner-app' });
      expect(stuck?.manual?.setup).toEqual({ kind: 'oauth-manual', reason: 'no authorization-server metadata' });
      warn.mockRestore();
    });

    test('a .tool whose sign-in endpoint fails validation answers the parser’s reason, even while the catalog holds the valid version', async () => {
      const toolsDir = join(root, wsId, KB_DIR, 'Plugins');
      const write = (tokenUrl: string) =>
        writeFile(
          join(toolsDir, 'crm.tool'),
          JSON.stringify({
            name: 'crm',
            type: 'http',
            url: 'https://api.crm.example/openapi.json',
            variables: [{ name: 'SIGNIN', scope: 'user', oauth: { clientId: 'c', authorizationUrl: HUBSPOT_ENDPOINTS.authorizationUrl, tokenUrl } }],
          }),
        );
      await write(HUBSPOT_ENDPOINTS.tokenUrl);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const svc = svcWith({ statusFor: vi.fn(async () => ({ status: 'open' as const })) });
      expect((await svc.listAccessible('user@example.com')).some((m) => m.name === 'crm')).toBe(true);

      await write('http://127.0.0.1/token');
      await expect(svc.liveDeclaration('user@example.com', 'crm', 'SIGNIN')).resolves.toEqual({
        refused: '`variables[0].oauth.tokenUrl` must use https',
      });
      await write('https://10.0.0.5/token');
      await expect(svc.liveDeclaration('user@example.com', 'crm', 'SIGNIN')).resolves.toEqual({
        refused: '`variables[0].oauth.tokenUrl` host is not allowed',
      });
      warn.mockRestore();
    });

    test('a plugin.json sign-in whose endpoint fails validation answers the reason too, not only a log line', async () => {
      await writeDeclaredServer({ clientId: 'owner-app', ...HUBSPOT_ENDPOINTS, tokenUrl: 'http://127.0.0.1/token' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const svc = svcWith({ statusFor: vi.fn(async () => ({ status: 'open' as const })) });
      const live = await svc.liveDeclaration('user@example.com', 'hubspot', 'HUBSPOT_TOKEN');
      expect(live?.refused).toContain('`variables[0].oauth.tokenUrl` must use https');
      // Located by position, never by the name the entry declared (the .tool parser's rule).
      expect(live?.refused).not.toContain('HUBSPOT_TOKEN');
      // The catalog's public listing is unchanged by this: the server is still left out.
      const catalog = await svc.listAccessibleCatalog('user@example.com');
      expect(catalog.tools.some((m) => m.name === 'hubspot')).toBe(false);
      warn.mockRestore();
    });

    test('a refusal is read-gated like the manual it would have been', async () => {
      await writeDeclaredServer({ clientId: 'owner-app', ...HUBSPOT_ENDPOINTS, tokenUrl: 'http://127.0.0.1/token' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const denyAll = {
        canRead: async () => false,
        canReadBatch: async (_w: string, _e: string, paths: string[]) => new Map(paths.map((p) => [p, false])),
      } as unknown as IAccessControl;
      const locked = realToolManualService({
        workspaceService,
        accessControl: denyAll,
        kb: testKbContext({ kbDirName: KB_DIR }),
        disk,
      });
      await expect(locked.liveDeclaration('user@example.com', 'hubspot', 'HUBSPOT_TOKEN')).resolves.toBeNull();
      warn.mockRestore();
    });

    // PINNED (since 8013ad667): with every Skills & Tools space unreadable, liveDeclaration('user@example.com', 'hubspot',
    // 'HUBSPOT_TOKEN') resolves null ("no sign-in declared") instead of rejecting. The released scan reads the spaces
    // through discoverInSpaces, which logs a space it cannot read and marks the scan incomplete, so scanDisk(undefined,
    // 'throw') no longer throws; liveDeclaration does not look at `incomplete`.
    test.fails('a workspace that cannot be opened is an error for a sign-in start, where the catalog answers empty', async () => {
      await writeDeclaredServer({ clientId: 'owner-app', ...HUBSPOT_ENDPOINTS });
      // Down every way a catalogue opens a branch: a draft's workspace, and a space's tree (8013ad667).
      const unavailable = async () => {
        throw new Error('workspace unavailable');
      };
      const down = { getOrCreateForBranch: unavailable, openForReading: unavailable, readPlaceOf: unavailable } as unknown as WorkspaceService;
      const allowAll = {
        canRead: async () => true,
        canReadBatch: async (_w: string, _e: string, paths: string[]) => new Map(paths.map((p) => [p, true])),
      } as unknown as IAccessControl;
      const svc = realToolManualService({
        workspaceService: down,
        accessControl: allowAll,
        kb: testKbContext({ kbDirName: KB_DIR }),
        disk,
      });
      // The catalog degrades to "nothing released" and tries again next scan…
      await expect(svc.listAccessible('user@example.com')).resolves.toEqual([]);
      // …but a sign-in start must not read that as "no sign-in declared".
      await expect(svc.liveDeclaration('user@example.com', 'hubspot', 'HUBSPOT_TOKEN')).rejects.toThrow(
        'workspace unavailable',
      );
    });

    test('answers no variable when the file declares none of that name, and null for an unreadable manual', async () => {
      await writeDeclaredServer({ clientId: 'owner-app', ...HUBSPOT_ENDPOINTS });
      const statusFor = vi.fn(async () => ({ status: 'oauth' as const, provider: OAUTH_PROVIDER }));
      const svc = svcWith({ statusFor });
      // The zero-config variable is synthesised by the catalog, not declared in any file.
      const bare = await svc.liveDeclaration('user@example.com', 'notion', 'MCP_OAUTH');
      expect(bare?.manual?.name).toBe('notion');
      expect(bare?.variable).toBeUndefined();
      expect(statusFor).not.toHaveBeenCalled();

      const denyAll = {
        canRead: async () => false,
        canReadBatch: async (_w: string, _e: string, paths: string[]) => new Map(paths.map((p) => [p, false])),
      } as unknown as IAccessControl;
      const locked = realToolManualService({
        workspaceService,
        accessControl: denyAll,
        kb: testKbContext({ kbDirName: KB_DIR }),
        disk,
      });
      await expect(locked.liveDeclaration('user@example.com', 'hubspot', 'HUBSPOT_TOKEN')).resolves.toBeNull();
    });
  });
});
