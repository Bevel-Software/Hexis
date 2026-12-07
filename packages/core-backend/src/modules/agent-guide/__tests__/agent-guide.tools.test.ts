import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { TOOL_DESCRIPTION_CAP, ToolRegistry } from '../../tool-registry/index.js';
import { createToolHandlerFactory } from '../../../__tests__/tool-wiring.js';
import { toolDef, type ToolContext } from '../../tool-helpers/index.js';
import { GET_AGENT_GUIDE_TOOL, registerAgentGuideTool } from '../agent-guide.tools.js';
import { DEFAULT_KB_LAYOUT } from '@bevel-software/platform-shared';
import { ConnectionScope } from '../../agent-scope/index.js';
import {
  START_HERE_SECTION_ID,
  WHOLE_GUIDE_SECTION,
  agentGuideSections,
  joinGuideSections,
  type RenderedGuideSection,
} from '../agent-guide.js';

let server: Server | null = null;

// The one owner of the test server: serve() closes the previous one before it
// opens another, and afterEach closes the last.
async function closeServer(): Promise<void> {
  const open = server;
  server = null;
  if (open) await new Promise<void>((resolve) => open.close(() => resolve()));
}

afterEach(closeServer);

const SECTIONS: RenderedGuideSection[] = [
  { id: 'introduction', title: 'Knowledge base', body: '# Knowledge base\n\nRead me.' },
  { id: 'access-control', title: 'Access control', body: '## Access control\n\nWho may do what.' },
  { id: 'knowledge-graph', title: 'Knowledge graph', body: '## Knowledge graph\n\nA distribution added this one.' },
];

describe('get_agent_guide', () => {
  async function serve(connectionScope?: ConnectionScope) {
    await closeServer();
    const registry = new ToolRegistry();
    const router = express.Router();
    // Stands in for the connection-key auth: the caller is a signed-in reader.
    const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.toolAuth = { source: 'internal', userId: 'u', scope: 'read' };
      next();
    };
    const resolve = async (): Promise<ToolContext> =>
      ({
        user: { id: 'u', email: 'a@x.io', name: 'A' },
        scope: 'read',
        source: 'internal',
        abortSignal: new AbortController().signal,
        workspaceService: {} as never,
        versionControlService: {} as never,
        events: {} as never,
        getFilesystem: async () => {
          throw new Error('the guide reads no file');
        },
        // The scope the connection was made with, as the real resolver hands it over.
        ...(connectionScope ? { connectionScope } : {}),
      }) as unknown as ToolContext;
    let reads = 0;
    let current: RenderedGuideSection[] = SECTIONS;
    registerAgentGuideTool(registry, router, auth, createToolHandlerFactory(resolve), async () => {
      reads += 1;
      return current;
    });
    const sectionsNow = (sections: RenderedGuideSection[]) => {
      current = sections;
    };
    // Another tool beside it, to see what the catalog does to each.
    registry.registerExternalTool(
      toolDef({ name: 'read_file', description: 'Read a file.', path: '/api/agent/tools/read_file', inputs: { type: 'object', properties: {} }, tags: [] }),
    );

    const web = express();
    web.use(express.json());
    web.use('/api', router);
    server = await new Promise<Server>((resolve) => {
      const s = web.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as AddressInfo).port;
    const call = async (body: Record<string, unknown> = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/agent/tools/${GET_AGENT_GUIDE_TOOL}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    return { registry, call, reads: () => reads, sectionsNow };
  }

  it('is on both surfaces, says what it returns and when to call it, and lists the sections the guide has now', async () => {
    const { registry } = await serve();
    for (const list of [registry.listExternal(), registry.listInternal()]) {
      const def = (await list).find((t) => t.name === GET_AGENT_GUIDE_TOOL);
      expect(def).toBeDefined();
      // What it is, then when to call it, in the tool's own voice: this is
      // the one description that says when the guide is read.
      expect(
        def!.description.startsWith(
          "The platform's guide to this knowledge base. Call it once at the start of work in a workspace, before the first read or change. ",
        ),
      ).toBe(true);
      expect(def!.description).not.toContain('ALWAYS');
      expect(def!.description).toContain('With no `section` it returns the start section');
      expect(def!.description).toContain('only `"all"` returns the whole guide.');
      // The read of the guide's name is the start too (`guideStartText`), never the whole guide.
      expect(def!.description).toContain('`read_file` on `AGENTS.md` at the KB root answers with the same start section');
      // The sections, a distribution's own included, by id and title.
      expect(def!.description).toContain(
        'Sections: `introduction` (Knowledge base), `access-control` (Access control), `knowledge-graph` (Knowledge graph).',
      );
      // The def wraps a tool's inputs as its request `body`; this one takes `section` and nothing else.
      const body = (def!.inputs as { properties: { body: { properties?: Record<string, unknown> } } }).properties.body;
      expect(Object.keys(body.properties ?? {})).toEqual(['section']);
    }
  });

  it('leaves every other tool the catalog lists with the description it registered, and no order to read the guide', async () => {
    const { registry } = await serve();
    const read = (await registry.listExternal()).find((t) => t.name === 'read_file')!;
    expect(read.description).toBe('Read a file.');
  });

  it('returns the whole guide, or one section by id, composed when asked', async () => {
    const { call, reads, sectionsNow } = await serve();
    expect(await call()).toEqual({
      status: 200,
      body: {
        guide: '# Knowledge base\n\nRead me.\n\n## Access control\n\nWho may do what.\n\n## Knowledge graph\n\nA distribution added this one.\n',
        // The complete list, whatever the description had room for.
        sections: [
          { id: 'introduction', title: 'Knowledge base' },
          { id: 'access-control', title: 'Access control' },
          { id: 'knowledge-graph', title: 'Knowledge graph' },
        ],
      },
    });
    expect(await call({ section: 'access-control' })).toEqual({
      status: 200,
      body: { guide: '## Access control\n\nWho may do what.', section: 'access-control', title: 'Access control' },
    });
    // A section the guide does not have is refused with the ones it has.
    const unknown = await call({ section: 'nope' });
    expect(unknown.status).toBe(400);
    expect(String(unknown.body.error)).toContain('The guide has no section "nope". Sections: `introduction`, `access-control`, `knowledge-graph`.');
    // Composed per call, never cached here: what the reader answers NOW is
    // what the next call returns, so a layout applied later is seen.
    expect(reads()).toBe(3);
    sectionsNow([{ id: 'introduction', title: 'Renamed', body: '# Renamed\n\nThe layout changed.' }]);
    expect(await call()).toEqual({
      status: 200,
      body: { guide: '# Renamed\n\nThe layout changed.\n', sections: [{ id: 'introduction', title: 'Renamed' }] },
    });
    expect(await call({ section: 'introduction' })).toMatchObject({ status: 200, body: { title: 'Renamed' } });
    expect((await call({ section: 'access-control' })).status).toBe(400);
    expect(reads()).toBe(6);
  });

  it('stays under the cap whatever a distribution adds: titles go first, then ids beyond what fits are counted', async () => {
    // A client cuts a long description from the end, and an id cut off is a
    // section an agent cannot ask for — so the description never carries a
    // cut list. Three forms, by what fits: ids with titles; ids alone; as
    // many ids as fit and the count of the rest, with the complete list on
    // the whole-guide response's `sections`.
    const { registry, call, sectionsNow } = await serve();
    const describedAs = async () => (await registry.listExternal()).find((t) => t.name === GET_AGENT_GUIDE_TOOL)!.description!;

    // Forty sections with long titles: the ids fit, the titles do not.
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: `section-${i}`,
      title: `A title long enough that forty of them do not fit, number ${i}`,
      body: `## Title ${i}\n\nBody.`,
    }));
    sectionsNow([...SECTIONS, ...many]);
    const idsOnly = await describedAs();
    expect(idsOnly.length).toBeLessThanOrEqual(TOOL_DESCRIPTION_CAP);
    for (const section of [...SECTIONS, ...many]) expect(idsOnly).toContain(`\`${section.id}\``);
    expect(idsOnly).not.toContain('(Knowledge base)');
    expect(idsOnly).not.toContain(' more');

    // Two hundred sections with long ids: not even the ids fit. The ones
    // that do are listed whole, the rest are counted, nothing is cut — and
    // the whole-guide response names every one.
    const flood = Array.from({ length: 200 }, (_, i) => ({
      id: `a-section-id-long-enough-that-two-hundred-never-fit-${i}`,
      title: `T${i}`,
      body: `## T${i}\n\nBody.`,
    }));
    sectionsNow([...SECTIONS, ...flood]);
    const counted = await describedAs();
    expect(counted.length).toBeLessThanOrEqual(TOOL_DESCRIPTION_CAP);
    expect(counted).toContain('`introduction`');
    const shown = (counted.match(/`[^`]+`(?=, |\.$)/g) ?? []).filter((id) => id.startsWith('`a-section-id') || id === '`introduction`' || id === '`access-control`' || id === '`knowledge-graph`');
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(203);
    expect(counted).toMatch(new RegExp(`and ${203 - shown.length} more, all named under \`sections\` in the answer\\.$`));
    // No id is ever cut mid-way: every listed id is one of the guide's.
    const all = new Set([...SECTIONS, ...flood].map((s) => `\`${s.id}\``));
    for (const id of shown) expect(all.has(id), id).toBe(true);
    const whole = (await call()).body as { sections: { id: string }[] };
    expect(whole.sections.map((s) => s.id)).toEqual([...SECTIONS, ...flood].map((s) => s.id));

    // With the platform's few, the titles are there.
    sectionsNow(SECTIONS);
    expect(await describedAs()).toContain('`introduction` (Knowledge base)');
  });

  it('answers a call without a section with the start section and every section, and `all` with the whole guide', async () => {
    const { call, sectionsNow } = await serve();
    const platform = await agentGuideSections(DEFAULT_KB_LAYOUT, undefined, { defaultBranch: 'production' });
    sectionsNow([...platform]);
    const index = platform.map((s) => ({ id: s.id, title: s.title }));
    const start = platform.find((s) => s.id === START_HERE_SECTION_ID)!;
    // The first call the handshake and this tool's own description ask for costs the start section, not the guide.
    expect(await call()).toEqual({
      status: 200,
      body: { guide: start.body, section: START_HERE_SECTION_ID, title: 'Start here', sections: index },
    });
    expect(start.body.replace(/\s+/g, ' ')).toContain('`production` is the default branch');
    expect(await call({ section: WHOLE_GUIDE_SECTION })).toEqual({
      status: 200,
      body: { guide: joinGuideSections(platform), sections: index },
    });
    // A refusal says how to reach both.
    const unknown = await call({ section: 'nope' });
    expect(String(unknown.body.error)).toContain('Omit `section` for the start section, or pass `"all"` for the whole guide.');
  });

  it('returns the platform\'s HTML views section on its own, and inside the whole guide', async () => {
    const { call, registry, sectionsNow } = await serve();
    const platform = await agentGuideSections(DEFAULT_KB_LAYOUT);
    sectionsNow([...platform]);
    const html = platform.find((s) => s.id === 'html-views')!;
    expect(await call({ section: 'html-views' })).toEqual({
      status: 200,
      body: { guide: html.body, section: 'html-views', title: 'HTML views' },
    });
    const whole = await call({ section: 'all' });
    expect(whole.body.guide).toBe(joinGuideSections(platform));
    expect(String(whole.body.guide)).toContain('## HTML views');
    // The description lists it, so an agent knows it can ask for it.
    const def = (await registry.listExternal()).find((t) => t.name === GET_AGENT_GUIDE_TOOL)!;
    expect(def.description).toContain('`html-views`');
  });

  /**
   * A connection made as a bot is told so at the top of the
   * guide it is sent to read first (the handshake's opening line points
   * there): the start section and the whole guide open with the line naming
   * the bot. The sections list and every single section are the same text
   * Myself gets.
   */
  it('opens the guide with the connection line for a connection made as a bot, and changes nothing else', async () => {
    const agent = { path: 'ship-it@agent.hexis', name: 'Ship It reviewer' };
    const narrowed = ConnectionScope.asBot(agent, null, 'fp');
    const line = narrowed.describe()!;
    expect(line).toContain('"Ship It reviewer" (ship-it@agent.hexis)');
    const platform = await agentGuideSections(DEFAULT_KB_LAYOUT);
    const index = platform.map((s) => ({ id: s.id, title: s.title }));
    const start = platform.find((s) => s.id === START_HERE_SECTION_ID)!;
    const access = platform.find((s) => s.id === 'access-control')!;

    const asAgent = await serve(narrowed);
    asAgent.sectionsNow([...platform]);
    const first = await asAgent.call();
    expect(String(first.body.guide).split('\n')[0]).toBe(`> ${line}`);
    expect(first.body).toEqual({
      guide: `> ${line}\n\n${start.body}`,
      connection: line,
      section: START_HERE_SECTION_ID,
      title: 'Start here',
      sections: index,
    });
    const whole = await asAgent.call({ section: WHOLE_GUIDE_SECTION });
    expect(whole.body).toEqual({ guide: `> ${line}\n\n${joinGuideSections(platform)}`, connection: line, sections: index });
    expect((await asAgent.call({ section: 'access-control' })).body).toEqual({
      guide: access.body,
      section: 'access-control',
      title: access.title,
    });

    // Myself: no line, no `connection`.
    const asEverything = await serve(ConnectionScope.myself());
    asEverything.sectionsNow([...platform]);
    expect((await asEverything.call()).body).toEqual({
      guide: start.body,
      section: START_HERE_SECTION_ID,
      title: 'Start here',
      sections: index,
    });
  });
});
