import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, it, expect, afterEach, vi } from 'vitest';

import type { IAccessControl } from '../../access/access-control.interface.js';
import { FixtureAccessControlService as AccessControlService } from '../../../__tests__/real-access.js';
import type { ISkillService, SkillSummary } from '../../skills/skills.contract.js';
import type { IToolManualService, ToolManualSummary } from '../../tool-manuals/tool-manuals.contract.js';
import type { IPluginIndexService, PluginCatalogEntry } from '../plugins.contract.js';
import { createTeamsRoutes } from '../teams.routes.js';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { releasedPlacesOf } from '../../../__tests__/released-places.js';

/**
 * `GET /api/teams` — what each group can use, by id, sliced to what the
 * caller already sees. The resolver is stubbed with two tables: what the
 * CALLER reads and what each GROUP reads; the route's job is the join.
 */

const ALI = 'ali@bevel.software';

const principals = (over: Partial<PluginCatalogEntry>): PluginCatalogEntry => ({
  name: 'gtm',
  displayName: 'GTM',
  folders: ['Plugins/GTM'],
  linkedRoots: [],
  linksAreManaged: true,
  skillCount: 0,
  toolCount: 0,
  brokenLinks: 0,
  owners: { roles: [], users: [] },
  writers: { roles: [], users: [] },
  readers: { restricted: true, roles: [], users: [] },
  isPrivate: false,
  warnings: [],
  ...over,
});

const CATALOG: PluginCatalogEntry[] = [
  principals({}),
  principals({ name: 'finance', displayName: 'Finance', folders: ['Plugins/Finance'] }),
  principals({ name: 'personal-ali', displayName: "Ali's plugin", folders: ['Plugins/personal-ali'] }),
];

const SKILLS: SkillSummary[] = [
  { name: 'outreach', description: '', path: 'Skills/Sales/outreach' },
  { name: 'ledger', description: '', path: 'Skills/Finance/ledger' },
  { name: 'weekly', description: '', path: 'Plugins/personal-ali/skills/weekly' },
];

const TOOLS: ToolManualSummary[] = [
  { slug: 'hubspot', name: 'HubSpot', path: 'Plugins/GTM/mcp.json', type: 'mcp' } as ToolManualSummary,
  { slug: 'books', name: 'Books', path: 'Plugins/Finance/books.tool', type: 'inline' } as ToolManualSummary,
  { slug: 'gmail', name: 'Gmail', path: 'Plugins/personal-ali/mcp.json', type: 'mcp' } as ToolManualSummary,
];

interface HarnessOpts {
  groups?: string[];
  /** What the caller reads. */
  caller?: string[];
  /** What each group reads; a group absent here is "not a group" (null). */
  team?: Record<string, string[]>;
  /** What the org-wide `everyone` principal reads. */
  everyone?: string[];
  email?: string | null;
  /** Whether the caller is an admin, who is shown every group. Defaults to true. */
  admin?: boolean;
  /** The groups the caller is a member of, which is all a non-admin is shown. */
  memberOf?: string[];
  /** The plugins whose own rules keep them private: read denied to everyone, only people named. */
  privatePlugins?: string[];
}

/** The org-wide entry every answer opens with — empty unless `everyone` says otherwise. */
const NOTHING_ORG_WIDE = { name: 'Everyone', plugins: [], skills: [], tools: [] };

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

async function harness(opts: HarnessOpts = {}) {
  const tableVerdict = (allowed: string[] | undefined, paths: string[]) =>
    new Map(paths.map((p) => [p, (allowed ?? []).includes(p)]));
  const accessControl = {
    // The deployment's principals: the same in every repository, asked of no workspace.
    principals: vi.fn(async () => ({ roles: [], groups: opts.groups ?? ['Sales Team'], people: [] })),
    canReadBatch: vi.fn(async (_w: string, _email: string, paths: string[]) => tableVerdict(opts.caller, paths)),
    canReadAsGroupBatch: vi.fn(async (_w: string, group: string, paths: string[]) =>
      opts.team && group in opts.team ? tableVerdict(opts.team[group], paths) : null,
    ),
    canReadAsEveryoneBatch: vi.fn(async (_w: string, paths: string[]) => tableVerdict(opts.everyone, paths)),
    isAdmin: vi.fn(async () => opts.admin ?? true),
    groupsOfUser: vi.fn(async () => opts.memberOf ?? []),
    // The real policy over the two stubs above: who sees which group is the
    // resolver's one answer, not something a route (or this double) decides.
    visibleGroups: (email: string, groups: readonly string[]) =>
      AccessControlService.prototype.visibleGroups.call(accessControl, email, groups),
  } as unknown as IAccessControl;
  const catalog = CATALOG.map((entry) => ({ ...entry, isPrivate: (opts.privatePlugins ?? []).includes(entry.name) }));
  const index = { catalog: async () => catalog, invalidate: () => undefined } as IPluginIndexService;
  const skills = { listSkills: async () => SKILLS } as unknown as ISkillService;
  const tools = { listAllSummaries: async () => TOOLS } as unknown as IToolManualService;

  const email = opts.email === undefined ? ALI : opts.email;
  const app = express();
  app.use('/api', (req, _res, next) => {
    if (email) req.userEmail = email;
    next();
  });
  app.use('/api', createTeamsRoutes(accessControl, index, skills, tools, testKbContext(), releasedPlacesOf(testKbContext())));
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { get: () => fetch(`${base}/api/teams`), accessControl };
}

describe('GET /api/teams', () => {
  const EVERYTHING = [
    'Plugins/GTM',
    'Plugins/GTM/access.md',
    'Plugins/Finance',
    'Plugins/Finance/access.md',
    'Skills/Sales/outreach/SKILL.md',
    'Skills/Finance/ledger/SKILL.md',
    'Plugins/personal-ali/skills/weekly/SKILL.md',
    'Plugins/GTM/mcp.json',
    'Plugins/Finance/books.tool',
    'Plugins/personal-ali/mcp.json',
  ];

  it('names what the team reads, by id, and only what the caller sees too', async () => {
    const h = await harness({
      groups: ['Sales Team', 'Finance Team'],
      caller: EVERYTHING,
      team: {
        'Sales Team': ['Plugins/GTM', 'Skills/Sales/outreach/SKILL.md', 'Plugins/GTM/mcp.json'],
        'Finance Team': ['Plugins/Finance', 'Skills/Finance/ledger/SKILL.md', 'Plugins/Finance/books.tool'],
      },
    });
    const res = await h.get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      teams: [
        NOTHING_ORG_WIDE,
        { name: 'Sales Team', plugins: ['gtm'], skills: ['outreach'], tools: ['hubspot'] },
        { name: 'Finance Team', plugins: ['finance'], skills: ['ledger'], tools: ['books'] },
      ],
    });
  });

  it('opens with Everyone — what the org-wide principal reads, cut to what the caller sees, ahead of every group', async () => {
    const h = await harness({
      groups: ['Sales Team'],
      caller: ['Plugins/GTM', 'Skills/Sales/outreach/SKILL.md', 'Plugins/GTM/mcp.json'],
      everyone: [
        'Plugins/GTM',
        'Plugins/Finance',
        'Skills/Sales/outreach/SKILL.md',
        'Skills/Finance/ledger/SKILL.md', // the caller cannot read it — withheld
        'Plugins/GTM/mcp.json',
      ],
      team: { 'Sales Team': ['Plugins/GTM'] },
    });
    expect(await (await h.get()).json()).toEqual({
      teams: [
        // Finance is org-wide readable and the caller can discover it: listed, like any team's.
        { name: 'Everyone', plugins: ['gtm', 'finance'], skills: ['outreach'], tools: ['hubspot'] },
        { name: 'Sales Team', plugins: ['gtm'], skills: [], tools: [] },
      ],
    });
  });

  it('lists Everyone even when nothing is org-wide, and when there are no groups at all', async () => {
    const h = await harness({ groups: [], caller: EVERYTHING });
    expect(await (await h.get()).json()).toEqual({ teams: [NOTHING_ORG_WIDE] });
  });

  it('withholds what the caller cannot read, whatever the team can: a skill, a tool, a private plugin', async () => {
    const h = await harness({
      privatePlugins: ['finance'],
      caller: ['Plugins/GTM', 'Skills/Sales/outreach/SKILL.md'],
      team: {
        'Sales Team': [
          'Plugins/GTM',
          'Plugins/Finance',
          'Skills/Sales/outreach/SKILL.md',
          'Skills/Finance/ledger/SKILL.md',
          'Plugins/GTM/mcp.json',
        ],
      },
    });
    expect(await (await h.get()).json()).toEqual({
      teams: [NOTHING_ORG_WIDE, { name: 'Sales Team', plugins: ['gtm'], skills: ['outreach'], tools: [] }],
    });
  });

  it('lists a plugin the caller cannot read when its rules do not keep it private: it is on their index, locked', async () => {
    const h = await harness({
      caller: [],
      team: { 'Sales Team': ['Plugins/Finance', 'Plugins/Finance/books.tool'] },
    });
    expect(await (await h.get()).json()).toEqual({
      // The plugin by name only: nothing it holds is listed.
      teams: [NOTHING_ORG_WIDE, { name: 'Sales Team', plugins: ['finance'], skills: [], tools: [] }],
    });
  });

  it('lists a private plugin for a caller who reads it', async () => {
    const h = await harness({
      privatePlugins: ['finance'],
      caller: ['Plugins/Finance'],
      team: { 'Sales Team': ['Plugins/Finance'] },
    });
    expect(await (await h.get()).json()).toEqual({
      teams: [NOTHING_ORG_WIDE, { name: 'Sales Team', plugins: ['finance'], skills: [], tools: [] }],
    });
  });

  it("never offers a personal plugin, or what lives in it, as a team's — whatever the resolver says", async () => {
    // The stub grants EVERYTHING to the team, the personal skill and tool
    // included (a hand-written grant inside a personal folder could): the
    // route withholds them by where they live, not by the verdict. The same
    // holds for the org-wide entry.
    const h = await harness({
      caller: EVERYTHING,
      everyone: EVERYTHING,
      team: { 'Sales Team': EVERYTHING },
    });
    const all = { plugins: ['gtm', 'finance'], skills: ['outreach', 'ledger'], tools: ['hubspot', 'books'] };
    expect(await (await h.get()).json()).toEqual({
      teams: [
        { name: 'Everyone', ...all },
        { name: 'Sales Team', ...all },
      ],
    });
  });

  it('skips a group the resolver no longer knows', async () => {
    const h = await harness({ groups: ['Sales Team', 'Gone'], caller: EVERYTHING, team: { 'Sales Team': [] } });
    expect(await (await h.get()).json()).toEqual({
      teams: [NOTHING_ORG_WIDE, { name: 'Sales Team', plugins: [], skills: [], tools: [] }],
    });
  });

  it('asks the resolver once for the caller, once for everyone and once per group, over one probe set', async () => {
    const h = await harness({ groups: ['A', 'B'], caller: EVERYTHING, team: { A: [], B: [] } });
    await h.get();
    expect(h.accessControl.canReadBatch).toHaveBeenCalledTimes(1);
    expect(h.accessControl.canReadAsEveryoneBatch).toHaveBeenCalledTimes(1);
    expect(h.accessControl.canReadAsGroupBatch).toHaveBeenCalledTimes(2);
    const [, , probes] = vi.mocked(h.accessControl.canReadBatch).mock.calls[0]!;
    // The same probe set, judged in the one repository that holds it.
    expect(vi.mocked(h.accessControl.canReadAsEveryoneBatch).mock.calls[0]![1]).toEqual(probes);
    // Personal folders are not probed at all — not as plugins, not for what
    // they hold; everything else is, once: every plugin folder, every
    // skill's SKILL.md, every tool's file.
    expect([...probes].sort()).toEqual(
      [
        'Plugins/GTM',
        'Plugins/GTM/mcp.json',
        'Plugins/Finance',
        'Plugins/Finance/books.tool',
        'Skills/Sales/outreach/SKILL.md',
        'Skills/Finance/ledger/SKILL.md',
      ].sort(),
    );
  });

  it("shows someone who is not an admin only the groups they are in, never another group's name", async () => {
    const h = await harness({
      groups: ['Sales Team', 'Finance Team'],
      caller: EVERYTHING,
      team: {
        'Sales Team': ['Plugins/GTM', 'Skills/Sales/outreach/SKILL.md', 'Plugins/GTM/mcp.json'],
        'Finance Team': ['Plugins/Finance', 'Skills/Finance/ledger/SKILL.md', 'Plugins/Finance/books.tool'],
      },
      admin: false,
      memberOf: ['Sales Team'],
    });
    const res = await h.get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      teams: [
        NOTHING_ORG_WIDE,
        { name: 'Sales Team', plugins: ['gtm'], skills: ['outreach'], tools: ['hubspot'] },
      ],
    });
    // A group that is not listed is not asked about either.
    expect(h.accessControl.canReadAsGroupBatch).not.toHaveBeenCalledWith(
      expect.anything(),
      'Finance Team',
      expect.anything(),
    );
  });

  it('shows someone in no group, who is not an admin, Everyone alone', async () => {
    const h = await harness({ groups: ['Sales Team'], caller: EVERYTHING, team: { 'Sales Team': [] }, admin: false });
    expect(await (await h.get()).json()).toEqual({ teams: [NOTHING_ORG_WIDE] });
  });

  it('shows an admin every group, including ones they are not in', async () => {
    const h = await harness({
      groups: ['Sales Team', 'Finance Team'],
      caller: EVERYTHING,
      team: { 'Sales Team': [], 'Finance Team': [] },
      admin: true,
      memberOf: [],
    });
    const body = (await (await h.get()).json()) as { teams: { name: string }[] };
    expect(body.teams.map((t) => t.name)).toEqual(['Everyone', 'Sales Team', 'Finance Team']);
  });

  it('is 401 without a caller', async () => {
    const h = await harness({ email: null });
    expect((await h.get()).status).toBe(401);
  });
});
