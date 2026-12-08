import { describe, expect, it } from 'vitest';
import {
  CALL_TOOL_CHAIN_NAME,
  CHAIN_FAILURES_RULE,
  CHAIN_LARGE_RESULTS_RULE,
  callLine,
  codeModeMetaTools,
  splitCallLine,
} from '@bevel-software/platform-mcp-core';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { EXTERNAL_KB_MANUAL_NAME } from '../../tool-manuals/index.js';
import type { UtcpTool } from '../tool.contract.js';
import type { registerSkillsTools } from '../../skills/index.js';
import { CLIENT_SHORT_CUT, TOOL_DESCRIPTION_CAP, clientVisibleLength, firstSentenceEnd } from '../description-length.js';
import { CAN_WRITE_CLAUSE } from '../../tool-helpers/index.js';
import {
  GET_AGENT_GUIDE_TOOL,
  TOOL_PREFIX_CAP,
  platformInstructions,
  sharedFileRules,
} from '../../agent-instructions/index.js';
import { isPlatformFile, platformFilesByDepth } from '@bevel-software/platform-shared';
import { emptySkills, hexisCatalog, hexisTools, servedMetaTools, unused } from '../../../__tests__/hexis-catalog.js';
import { ordersTheGuideFirst } from '../../../__tests__/tool-description.js';

/**
 * The cap exists because clients cut a long tool description, and they cut it
 * from the END — where the text specific to the tool sits. Agents reported
 * `file_stat`, `read_file`, `write_file` and `write_files` arriving as
 * "[truncated]". So this measures what a client is actually handed, and fails
 * NAMING the tool: the next paragraph someone appends to a description has to
 * answer to this test rather than to an agent's truncated catalog.
 *
 * The catalog is every registrar Hexis owns, mounted on stand-ins (see
 * `hexis-catalog.ts`). Tools PROXIED from connected MCP servers are not
 * measured — their text is the other server's.
 */

describe('no Hexis tool description is long enough to be cut', () => {
  it(`keeps every description a client is handed within ${TOOL_DESCRIPTION_CAP} characters`, async () => {
    const over = (await hexisTools())
      .map((t) => ({ tool: t.name, chars: clientVisibleLength(t) }))
      .filter((m) => m.chars > TOOL_DESCRIPTION_CAP)
      .sort((a, b) => b.chars - a.chars);
    // The message names the tool and its length, because "a description is too
    // long" sends the next reader back to measuring them by hand.
    expect(
      over,
      over.map((m) => `${m.tool}: ${m.chars} characters (cap ${TOOL_DESCRIPTION_CAP})`).join('\n'),
    ).toEqual([]);
  });

  it(`leaves the tool's own first sentence inside the shorter ${CLIENT_SHORT_CUT}-character cut`, async () => {
    // The cap does not answer the ~500-character cut; the ORDER of the text
    // does, and this is where that claim is checked rather than asserted in a
    // comment. A client that stops at 500 must still have the sentence saying
    // what the tool does — what it loses is the tail. The shared rules are
    // stated in the guide, which every client can call, and in the handshake
    // instructions as well, which Claude Code, Claude Desktop and Cursor put
    // in the system prompt and claude.ai on the web, the Agent SDK and Cline
    // drop. Lowering the cap to 500 would not buy this; only order does.
    const late = (await hexisTools())
      .map((t) => ({ tool: t.name, endsAt: firstSentenceEnd(t) }))
      .filter((m) => m.endsAt > CLIENT_SHORT_CUT)
      .sort((a, b) => b.endsAt - a.endsAt);
    expect(
      late,
      late
        .map((m) => `${m.tool}: first sentence ends at ${m.endsAt} (cut ${CLIENT_SHORT_CUT}) — lead with what it does`)
        .join('\n'),
    ).toEqual([]);
  });

  it('orders no reader to the guide from any served description: only the guide\'s own tool says when to call it', async () => {
    // A description says what its own tool does and when to call it. An order
    // on every tool to call ANOTHER tool first is what the connector
    // directories reject (Anthropic's review criteria: "Describe what the
    // tool does, and don't tell Claude how to behave"; OpenAI's plugin
    // guidelines ask the same). So the rule is held on EVERY list that goes
    // out, each surface on its own rather than deduplicated by name: what the
    // in-app agent is handed, what an MCP client lists, and the meta-tools
    // the hosted endpoint builds beside them.
    const { internal, external, metaTools } = await hexisCatalog();
    const served = [
      ...internal.map((tool) => ({ surface: 'in-app agent', tool })),
      ...external.map((tool) => ({ surface: 'MCP', tool })),
      ...metaTools.map((tool) => ({ surface: 'MCP meta-tool', tool: tool as unknown as UtcpTool })),
    ];
    expect(metaTools.map((t) => t.name).sort()).toEqual(['call_tool_chain', 'list_tools', 'tools_info']);
    // The check can fail: it knows the sentence every tool used to open with,
    // and the first line of the handshake instructions, which still sends an
    // agent to the guide: the instructions are where that belongs, and no
    // description.
    expect(ordersTheGuideFirst("Call `get_agent_guide` first and read the platform's guide before anything else here. Read a file.")).toBe(true);
    expect(ordersTheGuideFirst(platformInstructions(testKbContext().layout).split('\n')[0])).toBe(true);
    expect(ordersTheGuideFirst('First, call `get_agent_guide` and read the guide. Read a file.')).toBe(true);
    expect(ordersTheGuideFirst('Read a file.')).toBe(false);
    const ordering = served.filter((s) => ordersTheGuideFirst(s.tool.description)).map((s) => `${s.surface}: ${s.tool.name}`);
    expect(ordering, 'a description says what its own tool does, not to call the guide first').toEqual([]);
    // The guide's own tool is where "call this first" lives, in its own
    // voice: what it returns, and when to call it. On both surfaces.
    const guides = served.filter((s) => s.tool.name === GET_AGENT_GUIDE_TOOL);
    expect(guides.map((s) => s.surface).sort()).toEqual(['MCP', 'in-app agent']);
    for (const guide of guides) {
      expect(guide.tool.description, guide.surface).toContain(
        "The platform's guide to this knowledge base. Call it once at the start of work in a workspace, before the first read or change.",
      );
      expect(clientVisibleLength(guide.tool), guide.surface).toBeLessThanOrEqual(TOOL_DESCRIPTION_CAP);
    }
  });

  it('measures a prefixed tool with the prefix a client sees, not without it', async () => {
    // The four knowledge-base tools carry the deployment's tool prefix ahead of
    // their description on the MCP surface — up to `TOOL_PREFIX_CAP` characters
    // the admin writes. A cap applied to the bare description would pass while
    // the catalog the agent reads was over it by 300.
    const read = (await hexisTools()).find((t) => t.name === 'read_file');
    expect(read).toBeDefined();
    // Its own text, plus the prefix at ITS cap and the blank line between,
    // must fit, measured as the client sees it.
    expect(clientVisibleLength(read!)).toBeLessThanOrEqual(TOOL_DESCRIPTION_CAP);
  });

  it('fails, naming the tool, when a paragraph takes a description over the cap', () => {
    const padded = { name: 'write_file', description: 'x'.repeat(TOOL_DESCRIPTION_CAP + 1) } as UtcpTool;
    expect(clientVisibleLength(padded)).toBeGreaterThan(TOOL_DESCRIPTION_CAP);
    // A tool with no description at all is handed its `Call:` line alone —
    // the example counts toward the cap like any other text a client gets.
    const nothingCall = callLine(`${EXTERNAL_KB_MANUAL_NAME}.nothing`, undefined);
    expect(clientVisibleLength({ name: 'nothing' } as UtcpTool)).toBe(nothingCall.length);
    // A PREFIXED one is handed the prefix too, behind the line (no
    // description, so no blank line after the prefix), and that text is what
    // the client was handed. Measuring it as nothing would hide what it got.
    const readCall = callLine(`${EXTERNAL_KB_MANUAL_NAME}.read_file`, undefined);
    expect(clientVisibleLength({ name: 'read_file' } as UtcpTool)).toBe(readCall.length + 2 + TOOL_PREFIX_CAP);
  });

  it('measures the catalog, which is what a client lists — and says what is outside it', async () => {
    // The cap is about `tools/list`: a client cuts what it was sent. The ONE
    // long description this repository still writes is the in-process Mastra
    // `call_tool_chain`, which no client lists — the in-process agent is handed
    // it directly — and which OPENS with `@utcp/code-mode`'s own 2,500-character
    // usage guide, text this repository does not own. It is left as it is, on
    // purpose, and this assertion is what keeps that a stated fact rather than
    // an oversight: if it ever reaches the catalog, the cap test above measures
    // it like everything else.
    const { createCallToolChainTool } = await import('../../code-mode/index.js');
    const mastraTool = createCallToolChainTool(unused(), unused(), EXTERNAL_KB_MANUAL_NAME) as unknown as {
      description: string;
    };
    expect(mastraTool.description).toContain('UTCP CodeMode Tool Usage Guide');
    expect(mastraTool.description.length).toBeGreaterThan(TOOL_DESCRIPTION_CAP);
    expect((await hexisTools()).some((t) => t.description === mastraTool.description)).toBe(false);
  });
});

describe('every file tool opens with what it does and carries no shared paragraph', () => {
  /** The tools that used to carry the shared paragraphs — every `mount`ed one. */
  const FILE_TOOLS = [
    'read_file',
    'list_files',
    'file_stat',
    'grep',
    'write_file',
    'write_files',
    'edit_file',
    'delete_file',
    'delete_folder',
    'mkdir',
    'move_file',
    'copy_file',
    'unzip',
    'apply_file_upload',
  ];

  it('opens each description with its own text, not with an order to read the guide, and ends it as a sentence', async () => {
    const tools = await hexisTools();
    for (const name of FILE_TOOLS) {
      const def = tools.find((t) => t.name === name);
      expect(def, name).toBeDefined();
      expect(ordersTheGuideFirst(def!.description), `${name} must say what it does, not to call the guide first`).toBe(false);
      // What a client that cuts short keeps is the tool's own first sentence.
      expect(firstSentenceEnd(def!), name).toBeLessThanOrEqual(CLIENT_SHORT_CUT);
      // Ends with a full sentence, so nothing reads as cut off mid-thought.
      expect(def!.description!.trimEnd().endsWith('.'), name).toBe(true);
    }
  });

  it('no longer repeats a shared paragraph inside a description', async () => {
    const tools = await hexisTools();
    // One recognisable fragment per rule that moved out. Searched across EVERY
    // Hexis description, not only the file tools: a rule that came back by
    // being pasted into a neighbouring tool is the same regression.
    const moved = [
      'Content rule (the same on every file tool)',
      'they refuse documents, images, archives and other binary files',
      '`mode` decides what may happen at a path and DEFAULTS TO',
      'Images: keep them in an `assets/` folder',
      'Escape sequences: some clients decode them in arguments',
      'If this is refused for permissions',
      'Before your first read or change in a workspace',
      'Do NOT set `confirm: true` on your first call',
    ];
    for (const fragment of moved) {
      const carriers = tools.filter((t) => (t.description ?? '').includes(fragment)).map((t) => t.name);
      expect(carriers, `"${fragment}" is a shared rule and belongs in the shared places only`).toEqual([]);
    }
  });
});

describe('the shared rules describe the tools they name', () => {
  it('serves the chain description as what a chain does, with no order to read the guide, under the cap', async () => {
    // What a chain does with a failure, a large result or an image is true of
    // every call, so it is stated in the shared rules: in the guide and in
    // the handshake instructions. The chain's own description says what the
    // chain does, and carries neither those rules nor a pointer to them.
    const served = (await hexisTools()).find((t) => t.name === CALL_TOOL_CHAIN_NAME)!;
    // Its `Call:` line is the first line, as on every description, and what
    // follows it is the chain's own text.
    expect(served.description!.startsWith('Call: call_tool_chain(')).toBe(true);
    expect(splitCallLine(served.description!).rest).not.toBe('');
    expect(ordersTheGuideFirst(served.description)).toBe(false);
    expect(served.description!.trimEnd().endsWith('.')).toBe(true);
    expect(clientVisibleLength(served)).toBeLessThanOrEqual(TOOL_DESCRIPTION_CAP);
    // The other two are served the same way: their own text behind the line.
    for (const tool of servedMetaTools([]).filter((t) => t.name !== CALL_TOOL_CHAIN_NAME)) {
      expect(splitCallLine(tool.description!).call, tool.name).not.toBeNull();
      expect(ordersTheGuideFirst(tool.description), tool.name).toBe(false);
    }
  });

  it('states what a chain does in the shared rules, and not a second time on the chain', async () => {
    // Leaving the rules off the chain is only honest if they are THERE in
    // the shared places. These
    // two were paragraphs of the chain's description; they moved, whole, and a
    // description that kept them as well would be the long one a client cuts.
    const rule = sharedFileRules(testKbContext().layout, testKbContext().defaultBranch).find((r) => r.id === 'tool-chain')!;
    expect(rule.body).toContain(CHAIN_FAILURES_RULE);
    expect(rule.body).toContain(CHAIN_LARGE_RESULTS_RULE);
    const served = (await hexisTools()).find((t) => t.name === CALL_TOOL_CHAIN_NAME)!;
    expect(served.description).not.toContain(CHAIN_FAILURES_RULE);
    expect(served.description).not.toContain(CHAIN_LARGE_RESULTS_RULE);
    // What a chained read does to an image was already one of the shared rules.
    const content = sharedFileRules(testKbContext().layout, testKbContext().defaultBranch).find((r) => r.id === 'content-kinds')!;
    expect(content.body).toContain('image_omitted');
  });

  it('keeps the rules on the chain itself where no shared rules are served', () => {
    // The standalone bridge proxies a deployment whose guide it cannot name, so
    // it passes no pointer at all — and an agent there must still be told what a chain
    // that timed out, or answered too much, or read an image, does.
    const [chain] = codeModeMetaTools('hexis', []).filter((t) => t.name === CALL_TOOL_CHAIN_NAME);
    expect(chain.description).toContain(CHAIN_FAILURES_RULE);
    expect(chain.description).toContain(CHAIN_LARGE_RESULTS_RULE);
    expect(chain.description).toContain('image_omitted');
  });

  it('names a dry run only on the tools that take one', async () => {
    // A rule is worse than no rule when it promises an argument the tool
    // rejects: `delete_file` has no `dryRun`, so an agent told to preflight a
    // single-file delete gets a validation error on the safe call and learns to
    // skip it. Read off the schemas rather than asserted by hand.
    const rule = sharedFileRules(testKbContext().layout, testKbContext().defaultBranch).find((r) => r.id === 'dry-run-confirm')!;
    const tools = await hexisTools();
    // `toolDef` wraps a tool's own inputs under `body`, which is the schema a
    // client validates against — so that is where the argument either is or is not.
    const takesDryRun = (name: string): boolean => {
      const inputs = tools.find((t) => t.name === name)?.inputs as
        | { properties?: { body?: { properties?: Record<string, unknown> } } }
        | undefined;
      return inputs?.properties?.body?.properties?.dryRun !== undefined;
    };
    expect(takesDryRun('move_file')).toBe(true);
    expect(takesDryRun('delete_folder')).toBe(true);
    expect(takesDryRun('delete_file')).toBe(false);
    // Every tool that takes one, read off the catalog rather than listed here —
    // a hand-written list is what let `copy_file` gain a `dryRun` on dev while
    // the rule still named two tools, so an agent reading the guide was told
    // the copy had no preflight it could run.
    const withDryRun = tools.filter((t) => takesDryRun(t.name)).map((t) => t.name);
    expect(withDryRun.length, 'no tool takes a dryRun — the rule would be vacuous').toBeGreaterThan(1);
    for (const name of withDryRun) {
      expect(rule.body, name).toContain(name);
    }
    // Named, but as the tool that has none — never as one that takes one.
    expect(rule.body).toContain('delete_file takes neither');
    expect(rule.body).not.toContain('move_file, delete_file and delete_folder take');
  });

  it('gives each platform file the depth it actually counts at', () => {
    const rule = sharedFileRules(testKbContext().layout, testKbContext().defaultBranch).find((r) => r.id === 'managed-items')!;
    const { anyDepth, rootOnly } = platformFilesByDepth(testKbContext().layout);
    // The split is the half of the rule a list of names leaves out, and
    // `isPlatformFile` is the predicate the prose has to match.
    expect(rule.body).toContain(`${anyDepth.map((n) => `\`${n}\``).join(' or ')} in any folder`);
    expect(rule.body).toContain(`${rootOnly.map((n) => `\`${n}\``).join(' or ')} at the repository root`);
    for (const name of anyDepth) expect(isPlatformFile(`Deep/Folder/${name}`, testKbContext().layout), name).toBe(true);
    for (const name of rootOnly) expect(isPlatformFile(`Deep/Folder/${name}`, testKbContext().layout), name).toBe(false);
  });

  it('says what unzip extracts, rather than that it takes any bytes', () => {
    const rule = sharedFileRules(testKbContext().layout, testKbContext().defaultBranch).find((r) => r.id === 'content-kinds')!;
    // `unzip` refuses anything but a `.zip` (`workspace.service.ts`: "Only .zip
    // files can be extracted"), so the byte-tool clause must not sweep it in.
    expect(rule.body).toContain('unzip extracts the entries of a `.zip`');
    expect(rule.body).not.toContain('and unzip act on bytes of any kind');
  });
});

/** A realistic catalog: forty skills with names as long as real ones, so the skill tools' name lists are full. */
const fortySkills = {
  listSkills: async () =>
    Array.from({ length: 40 }, (_, i) => ({
      name: `specialist-skill-number-${i}`,
      description: 'A skill.',
      path: `Plugins/Everyone/specialist-skill-number-${i}`,
    })),
} as unknown as Parameters<typeof registerSkillsTools>[4];

describe('the four tools that report canWrite say what `false` means', () => {
  const FOUR = ['list_skills', 'get_skill', 'list_files', 'read_file'];

  it.each([
    ['an empty skill catalog', emptySkills],
    ['a forty-skill catalog', fortySkills],
  ])('carries the clause within the caps, with %s', async (_label, skills) => {
    const tools = (await hexisTools(skills)).filter((t) => FOUR.includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual([...FOUR].sort());
    for (const tool of tools) {
      expect(tool.description, tool.name).toContain(CAN_WRITE_CLAUSE);
      expect(clientVisibleLength(tool), tool.name).toBeLessThanOrEqual(TOOL_DESCRIPTION_CAP);
      expect(firstSentenceEnd(tool), tool.name).toBeLessThanOrEqual(CLIENT_SHORT_CUT);
    }
  });

  it('keeps the clause ahead of the skill names a client may cut from the end', async () => {
    for (const tool of (await hexisTools(fortySkills)).filter((t) => t.name === 'list_skills' || t.name === 'get_skill')) {
      expect(tool.description!.indexOf(CAN_WRITE_CLAUSE), tool.name).toBeLessThan(tool.description!.indexOf('specialist-skill-number-0'));
    }
  });
});
