import type { Router, RequestHandler } from 'express';
import type { IToolRegistry, UtcpTool } from '../tool-registry/index.js';
import type { KbContext } from '../../shared/kb-context.js';
import type { CataloguePlaces } from '../spaces/index.js';
import type { ToolContext, ToolHandlerFactory } from '../tool-helpers/index.js';
import { toolDef, declareRouteTool } from '../tool-helpers/index.js';
import type { IAccessControl } from '../access/index.js';
import { utcpNamespacedKey } from '../../shared/utcp-namespace.js';
import { gitBranchOf } from '../../shared/workspace-id.js';
import type { ConnectorScope, IToolManualService } from './tool-manuals.contract.js';
import type { HiddenToolSource } from '../../shared/hidden-tools.js';
import { scopesCovered, userSecretGap } from '../secrets-vault/index.js';

/**
 * What `list_tool_setup` needs from the secrets vault (structurally satisfied
 * by `ISecretsVaultService.statusFor`). A local port keeps this module free of
 * the vault service — the same decoupling discipline as
 * `McpAuthDiscoveryPort` in the service. Only the vault's pure readiness rule
 * (`userSecretGap`, its exported contract) is imported, the one the MCP proxy
 * hides tools by.
 */
export interface VariableStatusPort {
  statusFor(
    userId: string,
    keys: string[],
  ): Promise<
    {
      key: string;
      adminConfigured: boolean;
      /** What the owner's row is: a sign-in needs an `oauth` one, not a key left from when the variable was static. */
      adminKind?: 'static' | 'oauth' | null;
      userConfigured: boolean;
      userAuthorized?: boolean;
      /** For a shared (workspace) sign-in: the owner's row holds tokens, and what they were granted. */
      adminAuthorized?: boolean;
      adminGrantedScopes?: string;
      userKind?: 'static' | 'oauth' | null;
      grantedScopes?: string;
    }[]
  >;
}

/**
 * Registers the tool-manual catalog tools (both surfaces) and hosts their
 * endpoints:
 *
 *  - `list_local_tools` — local-only manuals (`remote: false`) the remote proxy
 *    can't serve; the agent reads their `.tool` path and self-configures.
 *  - `list_tool_setup` — configuration status of every accessible manual, so an
 *    agent can EXPLAIN the remaining setup to the admin. Deliberately
 *    read-only: secret VALUES are never set (or returned) through a tool — the
 *    admin pastes them into the tool editor; users sign in on /connect.
 */
export function registerToolManualsTools(
  registry: IToolRegistry,
  router: Router,
  toolAuth: RequestHandler,
  toolHandler: ToolHandlerFactory,
  toolManualService: IToolManualService,
  deps: {
    accessControl: IAccessControl;
    variableStatus: VariableStatusPort;
    /** Which branch tools are served from, and its clone. */
    kb: Pick<KbContext, 'defaultBranchName' | 'defaultBranchOf' | 'defaultWorkspaceId'>;
    /** Where each tool's file is kept and judged. */
    places: Pick<CataloguePlaces, 'ask'>;
    /** The plugins, so a local tool names the plugin the local server fetches (by id) to run it. */
    plugins: { catalog(): Promise<Array<{ name: string; folders: string[] }>> };
    /**
     * Where a hidden tool's schema finding comes from (the MCP proxy).
     * Optional: a deployment with no MCP surface has nothing to report, and
     * `hiddenTools` is then empty everywhere.
     */
    hiddenTools?: HiddenToolSource;
    /**
     * The app's own address (`PUBLIC_FRONTEND_URL`), for the two places a
     * person finishes a tool's setup: the Connect page, and a tool's page.
     * An agent told only "the Connect page" passes those words on, and the
     * person does not know where that is.
     */
    publicFrontendUrl: string;
  },
): void {
  const appUrl = deps.publicFrontendUrl.replace(/\/+$/, '');
  const connectUrl = `${appUrl}/connect`;
  // The address the app itself hands out for a tool by slug (the sign-in's
  // `returnTo`): it lands on the tool's page, wherever its file is.
  const toolPageUrl = (slug: string) => `${appUrl}/skills-and-tools/tools/${encodeURIComponent(slug)}`;
  registry.registerExternalTool((ctx) =>
    buildListLocalToolsDef(toolManualService, ctx.userEmail, ctx.connectionScope?.connectorFilter()),
  );
  registry.registerInternalTool((ctx) => buildListLocalToolsDef(toolManualService, ctx.userEmail));
  // The def above is built per catalog listing (its description names the
  // tools configured for THIS caller), so declare the arguments here as well:
  // a direct REST call that lands before the first listing must be checked
  // against them too.
  declareRouteTool('list_local_tools', LIST_LOCAL_TOOLS_INPUTS);

  // The local server's discovery read (`discovery`): it asks this route at
  // startup for the connectors it must materialize, whatever tools the
  // connection is offered — a connection made as an agent configuration that omits
  // the tool is answered its connectors, not refused, or the local server
  // could not start for that agent at all.
  router.post(
    '/agent/tools/list_local_tools',
    toolAuth,
    toolHandler(async (_args, ctx: ToolContext) => {
      const within = ctx.connectionScope?.connectorFilter();
      const tools = await (within
        ? toolManualService.listLocalOnly(ctx.user.email, within)
        : toolManualService.listLocalOnly(ctx.user.email));
      // The plugin a tool is in: the one whose folder holds its file most closely.
      const catalog = await deps.plugins.catalog();
      const pluginOf = (path: string): string | null => {
        let best: { name: string; folder: string } | null = null;
        for (const plugin of catalog) {
          for (const folder of plugin.folders) {
            if (path.startsWith(`${folder}/`) && (!best || folder.length > best.folder.length)) best = { name: plugin.name, folder };
          }
        }
        return best?.name ?? null;
      };
      return { tools: tools.map((tool) => ({ ...tool, plugin: pluginOf(tool.path) })) };
    }, { discovery: true }),
  );

  const { places } = deps;
  const varKey = (manualName: string, varName: string) => utcpNamespacedKey(manualName, varName);

  const listSetupDef = toolDef({
    name: 'list_tool_setup',
    // What each FIELD means is documented on the field, in `outputs` below:
    // `setup.kind`, `variables`, `invalid` and `hiddenTools` each carried a
    // paragraph here, which made this description two thousand characters and
    // so the first thing a client cut. The description says what the tool
    // answers and the four things an agent cannot read off a field.
    //
    // It sits a few characters under `TOOL_DESCRIPTION_CAP` WITH the guide-first
    // sentence the registry puts in front of it (`tool-registry/guide-first.ts`)
    // and the `Call:` line generated ahead of everything,
    // which is why every sentence here is the short form: the `hiddenTools`
    // clause and that opener both came out of the same budget, and what a
    // hidden tool's entry CONTAINS is on the field below rather than here.
    description:
      'Configuration status of every `.tool` the current user can access: what each needs set up and what is ' +
      'configured, as `{ tools, invalid, onBranchOnly, connectUrl, note? }`. Scoped to the CALLER: a `.tool` it cannot READ is ' +
      "absent, and a `user` variable's flags are the caller's own. An `admin` variable with `oauth` is a WORKSPACE " +
      "connection: `authorized` is the owner's connection, which only a writer of the tool can make or remake. " +
      'Secret VALUES are never returned or set through a tool: an admin enters them in the tool editor; users sign ' +
      'in on /connect. Setting shared secrets is gated by `canWrite` on the `.tool` FILE (its frontmatter verbs and ' +
      'the access.md chain), not by a platform role. `hiddenTools` names the tools Hexis hides for an invalid ' +
      'schema. The listing is the RELEASED catalog (default branch only): a server or `.tool` declared on a draft is ' +
      'not listed, callable or signed in to until merged. Pass `branch`: `onBranchOnly` names each tool ' +
      'declared there that the default branch does not serve yet — open a change request and ask the user to merge it.',
    path: '/api/agent/tools/list_tool_setup',
    inputs: {
      type: 'object',
      properties: {
        branch: {
          type: 'string',
          description:
            'Optional: the draft branch you are working on. Tools declared there but not yet on the default ' +
            'branch are reported in `onBranchOnly`. Omit (or pass the default branch) for the catalog alone.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    outputs: {
      type: 'object',
      properties: {
        tools: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              slug: { type: 'string' },
              name: { type: 'string', description: 'The manual id — the namespace secrets bind to.' },
              path: { type: 'string' },
              type: { type: 'string' },
              pageUrl: {
                type: 'string',
                description:
                  "The tool's page in the app, where someone who may edit it sets a shared value. Give the person " +
                  'this link, not the file path.',
              },
              setup: {
                type: ['object', 'null'],
                description: "An MCP server's sign-in requirement; null for non-mcp tools.",
                properties: {
                  kind: {
                    type: 'string',
                    description:
                      '`open` = no sign-in; `oauth-auto` = sign-in was configured automatically; `oauth-manual` = the ' +
                      'sign-in needs an OAuth app the owner registers with the provider: a writer declares its client ' +
                      'id on a `user`-scoped variable with an `oauth` block — in the plugin.json extensions entry for ' +
                      'an mcp.json server (endpoints are discovered from the server; PKCE is on by default), or in the ' +
                      '`.tool` file with explicit URLs — and pastes the client secret on the tool\'s page.',
                  },
                  reason: {
                    type: 'string',
                    description: 'Present only while something still blocks the sign-in, and says what.',
                  },
                },
              },
              canWrite: {
                type: 'boolean',
                description: 'You may write this `.tool` FILE, which is what gates setting its shared secrets.',
              },
              hiddenTools: {
                type: 'array',
                description:
                  'Tools of this server kept off every agent surface for an invalid input schema. Empty ' +
                  'unless the caller may write this tool.',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', description: 'The name the tool would have been offered under.' },
                    path: { type: 'string', description: 'JSON Pointer to the place in the schema that is not valid.' },
                    reason: { type: 'string', description: 'Why that place is not valid, in the validator\'s words.' },
                    marker: { type: 'string', description: 'The one sentence the tool page shows for this tool.' },
                  },
                  required: ['name', 'path', 'reason', 'marker'],
                },
              },
              variables: {
                type: 'array',
                description:
                  'What this tool needs configured, and by whom: per variable, whether the shared (admin) value is ' +
                  'set and whether the CURRENT user has set or authorized their own.',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    scope: { type: 'string', description: '`admin` (one shared value) or `user` (per user).' },
                    label: { type: ['string', 'null'] },
                    oauth: { type: 'boolean', description: 'Filled by signing in on /connect, not by a value.' },
                    adminConfigured: {
                      type: 'boolean',
                      description:
                        'Shared value set (plain admin vars), or the owner finished provider setup (OAuth vars).',
                    },
                    userConfigured: { type: 'boolean' },
                    authorized: {
                      type: ['boolean', 'null'],
                      description:
                        'OAuth vars: a token is stored that covers the declared scopes — the current user\'s for a `user` ' +
                        'variable, the WORKSPACE connection an owner made for an `admin` one (a managed connector enabled ' +
                        'as one shared connection; a reader cannot connect that, a writer of the tool can).',
                    },
                    managed: {
                      type: 'object',
                      description:
                        'Present when the sign-in goes through a managed connector (the distribution\'s own OAuth app, a ' +
                        'broker doing the round-trip): which connector and scope set. Members connect on /connect; an ' +
                        'owner needs no client secret for it.',
                      properties: { connectorId: { type: 'string' }, scopeSet: { type: 'string' } },
                      required: ['connectorId', 'scopeSet'],
                    },
                  },
                  required: ['name', 'scope', 'oauth', 'adminConfigured', 'userConfigured'],
                },
              },
            },
            required: ['slug', 'name', 'path', 'type', 'pageUrl', 'canWrite', 'hiddenTools', 'variables'],
          },
        },
        connectUrl: {
          type: 'string',
          description:
            'The Connect page, where each person enters their own value or signs in. Give the person this link ' +
            "and the variable's `label`, which is what the entry is called there.",
        },
        invalid: {
          type: 'array',
          description:
            '`.tool` files the scan refused — the ONLY tools missing from `tools`; every other tool is listed and ' +
            'callable. Each names the file and why it was refused, with the line/column or field where the validation ' +
            'failed. Fix the file (or delete it) and the next call lists it as a normal tool, with nothing to restart ' +
            'or reconnect. Never contains a secret value.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'KB path of the refused `.tool` file (read it with `read_file`).' },
              reason: { type: 'string', description: 'The validation message, with its location where there is one.' },
            },
            required: ['path', 'reason'],
          },
        },
        onBranchOnly: {
          type: 'array',
          description:
            'Tools declared on `branch` that the default branch does not serve yet — absent from `tools` and ' +
            'from every tool surface until the branch is merged. Empty without `branch`.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              path: { type: 'string' },
              type: { type: 'string' },
              branch: { type: 'string' },
            },
            required: ['name', 'path', 'type', 'branch'],
          },
        },
        note: {
          type: 'string',
          description:
            'Present when something is left to do: what it takes for the tools in `onBranchOnly` to go live, and for ' +
            'tools that need your own value or sign-in to work.',
        },
      },
      required: ['tools', 'invalid', 'onBranchOnly', 'connectUrl'],
    },
    tags: ['tools'],
  });
  registry.registerInternalTool(listSetupDef);
  registry.registerExternalTool(listSetupDef);
  router.post(
    '/agent/tools/list_tool_setup',
    toolAuth,
    toolHandler(async (args, ctx: ToolContext) => {
      // The in-app agent is focused on its own draft; an external caller names it.
      const branch = typeof args.branch === 'string' && args.branch ? args.branch : ctx.focusedBranch;
      const within = ctx.connectionScope?.connectorFilter();
      // The catalog comes back whole — what parsed AND what was refused — from
      // ONE scan, so the refused files cost no second walk of the workspace and
      // the two halves cannot disagree about which files made it.
      const [{ tools: manuals, invalid }, pending] = await Promise.all([
        // Only the connectors the caller's connection loads: setup is counted
        // for the tools this connection can call, not every one the person can.
        within
          ? toolManualService.listAccessibleCatalog(ctx.user.email, within)
          : toolManualService.listAccessibleCatalog(ctx.user.email),
        branch ? toolManualService.listDeclaredOnlyOnBranch(ctx.user.email, branch, within) : Promise.resolve([]),
      ]);
      const allKeys = manuals.flatMap((m) => (m.variables ?? []).map((v) => varKey(m.name, v.name)));
      const status = await deps.variableStatus.statusFor(ctx.user.id, allKeys);
      const statusByKey = new Map(status.map((s) => [s.key, s]));
      const tools = await Promise.all(
        manuals.map(async (m) => {
          // Asked in the repository that holds the tool's file.
          const canWrite = await places.ask(
            m.path,
            (wsId, repositoryPath) => deps.accessControl.canWrite(wsId, ctx.user.email, repositoryPath),
            false,
          );
          return {
            slug: m.slug,
            name: m.name,
            path: m.path,
            type: m.type,
            pageUrl: toolPageUrl(m.slug),
            setup: m.setup ?? null,
            canWrite,
            // The marker goes only to the people who manage the server — the
            // same verdict that gates setting its shared secrets. A caller who
            // may only READ the tool is told nothing about it: they cannot fix
            // the schema, and the tool is simply not among the ones they can call.
            hiddenTools: canWrite ? (deps.hiddenTools?.hiddenFor(m.name) ?? []) : [],
            variables: (m.variables ?? []).map((v) => {
              const st = statusByKey.get(varKey(m.name, v.name));
              const isOAuth = v.oauth != null;
              // A sign-in counts as authorized when a token is stored AND it
              // still covers what the tool declares — the one readiness rule,
              // so this flag agrees with the sign-in note below. A shared
              // sign-in (a managed workspace connection) reads the owner's
              // row: it is everyone's once an owner has connected it.
              const authorized = isOAuth
                ? v.scope === 'admin'
                  ? st?.adminAuthorized === true && scopesCovered(v.oauth?.scopes, st.adminGrantedScopes)
                  : st?.userAuthorized === true && scopesCovered(v.oauth?.scopes, st.grantedScopes)
                : null;
              return {
                name: v.name,
                scope: v.scope,
                label: v.label ?? null,
                oauth: isOAuth,
                adminConfigured: st?.adminConfigured ?? false,
                userConfigured: st?.userConfigured ?? false,
                authorized,
                ...(v.oauth?.managed ? { managed: v.oauth.managed } : {}),
              };
            }),
          };
        }),
      );
      const onBranchOnly = pending.map((p) => ({ ...p, branch: branch! }));
      const notes: string[] = [];
      if (onBranchOnly.length > 0) {
        // The names an agent passes back: git's own, of the draft's repository.
        const released = gitBranchOf(deps.kb.defaultBranchOf(branch!)) || deps.kb.defaultBranchName;
        notes.push(
          `${onBranchOnly.map((p) => `\`${p.name}\``).join(', ')} ${onBranchOnly.length === 1 ? 'is' : 'are'} declared on ` +
            `\`${gitBranchOf(branch!)}\` only. Tools are served from \`${released}\`, so ${onBranchOnly.length === 1 ? 'it stays' : 'they stay'} ` +
            'unlisted, uncallable and without a sign-in until that branch is merged: open a change request with ' +
            `\`open_change_request\` (target \`${released}\`), then ask the user to review and merge it in the app.`,
        );
      }
      // The person's own part, said where the agent is when a tool "does not work": the
      // reconnect step is the one agents leave out (the agent-guide benchmark, 2026-10-26).
      // By the rule the proxy hides a tool by (`userSecretGap`), so the note
      // names every tool that is hidden for want of the caller's own value. A
      // sign-in waits on the owner's provider setup (an OAuth admin row, not a
      // key left from when the variable was static — the Connect page counts
      // that setup incomplete and the sign-in start refuses it): until then
      // there is nothing to sign in to.
      const needYou = manuals.filter((m) =>
        (m.variables ?? []).some((v) => {
          if (v.scope !== 'user') return false;
          const st = statusByKey.get(varKey(m.name, v.name));
          const gap = userSecretGap({ oauth: v.oauth != null, oauthScopes: v.oauth?.scopes }, st);
          return gap !== null && (v.oauth == null || (st?.adminConfigured === true && st.adminKind === 'oauth'));
        }),
      );
      if (needYou.length > 0) {
        notes.push(
          `${needYou.map((t) => `\`${t.name}\``).join(', ')} ${needYou.length === 1 ? 'needs' : 'need'} your own value or sign-in. ` +
            `Set it yourself on the Connect page (${connectUrl}), never in the chat; then reconnect your assistant, or ` +
            'start a new chat, so the tool is listed.',
        );
      }
      if (notes.length === 0) return { tools, invalid, onBranchOnly, connectUrl };
      return { tools, invalid, onBranchOnly, connectUrl, note: notes.join(' ') };
    }),
  );
}

/** "Local-only tools configured for you: `a`, `b`." (or a none note), filtered to what the caller may read. */
async function localToolsLine(svc: IToolManualService, userEmail?: string, within?: ConnectorScope): Promise<string> {
  if (!userEmail) return 'No local-only tools are currently configured.';
  const tools = await (within ? svc.listLocalOnly(userEmail, within) : svc.listLocalOnly(userEmail));
  if (tools.length === 0) return 'No local-only tools are currently configured.';
  return `Local-only tools configured for you: ${tools.map((t) => `\`${t.name}\``).join(', ')}.`;
}

/** `list_local_tools` takes nothing; a const so the route and the def share one declaration. */
const LIST_LOCAL_TOOLS_INPUTS = { type: 'object' as const, properties: {}, additionalProperties: false };

async function buildListLocalToolsDef(svc: IToolManualService, userEmail?: string, within?: ConnectorScope): Promise<UtcpTool> {
  return toolDef({
    name: 'list_local_tools',
    description:
      'List tools your workspace admins configured that run ONLY in a local environment ' +
      '(e.g. a self-hosted MCP server on localhost) and therefore cannot be called through this ' +
      'remote endpoint. To CALL them, run the workspace as a local MCP server instead of this one: ' +
      '`npx @bevel-software/hexis-mcp --url <workspace-url> --key <connection-key>` serves every tool ' +
      'you have here plus these, because it runs where they exist — and it resolves each tool\'s ' +
      'declared variables from this workspace\'s secrets, so nothing has to be hand-placed on that ' +
      'machine. Otherwise each entry gives the tool’s name and its `.tool` file ' +
      'path in the knowledge base — read that file with `read_file` and wire the tool into your local ' +
      'setup by hand. ' +
      (await localToolsLine(svc, userEmail, within)),
    path: '/api/agent/tools/list_local_tools',
    inputs: LIST_LOCAL_TOOLS_INPUTS,
    outputs: {
      type: 'object',
      properties: {
        tools: {
          type: 'array',
          description: 'Local-only tools (name + KB path).',
          items: {
            type: 'object',
            properties: {
              slug: { type: 'string', description: 'How the tool is addressed on this API.' },
              name: { type: 'string' },
              path: { type: 'string', description: 'KB path of the `.tool` file (read it with read_file).' },
            },
          },
        },
      },
    },
    tags: ['tools'],
  });
}
