import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { ISkillService, SkillSummary } from '../skills.contract.js';
import { createSkillUsageRoutes, type SkillUsageAuditSource, type SkillUsageRouteDeps } from '../skill-usage.routes.js';
import { createSkillsRoutes } from '../skills.routes.js';
import type { SkillEventRow } from '../../audit/skill-usage.js';

const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

const skill = (over: Partial<SkillSummary>): SkillSummary => ({
  name: 'rfi',
  description: 'Draft an RFI',
  path: 'Plugins/Everyone/rfi',
  ...over,
});

/** One ok skill load, through a connection key unless said otherwise. */
const load = (manual: string, at: number, userId = 'u-1', keyId = 'k-1'): SkillEventRow => ({
  manual,
  userId,
  keyId,
  connectionId: null,
  pagePath: null,
  at: new Date(at),
});

function makeDeps(opts: {
  skills?: SkillSummary[];
  events?: SkillEventRow[] | 'fail';
  retentionDays?: number | null;
  now?: () => number;
  listSkills?: ISkillService['listSkills'];
  pluginMembership?: SkillUsageRouteDeps['pluginMembership'];
}) {
  const skills = {
    listSkills:
      opts.listSkills ??
      (opts.skills !== undefined
        ? vi.fn(async () => opts.skills)
        : vi.fn(async () => {
            throw new Error('The skill catalog is unavailable');
          })),
  } as unknown as ISkillService;
  const audit: SkillUsageAuditSource = {
    skillEventsSince:
      opts.events === 'fail'
        ? vi.fn(async () => {
            throw new Error('audit log not readable');
          })
        : vi.fn(async () => opts.events ?? []),
  };
  return {
    skills,
    audit,
    pluginMembership: opts.pluginMembership,
    retentionDays: () => (opts.retentionDays === undefined ? 90 : opts.retentionDays),
    now: opts.now ?? (() => NOW),
  };
}

/**
 * The stub-middleware pattern of audit.routes.test.ts: the middleware stamps
 * the caller the way the real session gate does, but only when the request
 * carries a credential, so "no credential" reaches the route unauthenticated.
 */
function makeApp(deps: SkillUsageRouteDeps, opts: { as?: string } = {}) {
  const app = express();
  app.use((req, _res, next) => {
    if (opts.as !== undefined) {
      req.userId = 'u-alice';
      req.userEmail = opts.as;
    }
    next();
  });
  app.use('/api', createSkillUsageRoutes(deps));
  return app;
}

let server: Server;
afterEach(() => {
  server?.close();
  vi.clearAllMocks();
});

async function listen(app: express.Express): Promise<string> {
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

describe('skill usage routes: the skill list', () => {
  it('lists only the skills the caller can read, also when an unreadable one has usage', async () => {
    const deps = makeDeps({
      skills: [skill({ name: 'a', path: 'Plugins/Everyone/a' }), skill({ name: 'b', path: 'Plugins/Everyone/b' })],
      events: [load('Plugins/Everyone/a', NOW - DAY), load('Plugins/Secret/c', NOW - DAY)],
    });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const res = await fetch(`${base}/api/skill-usage`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skills.map((s: { name: string }) => s.name).sort()).toEqual(['a', 'b']);
    expect(body.skills.map((s: { path: string }) => s.path)).not.toContain('Plugins/Secret/c');
    expect(deps.skills.listSkills).toHaveBeenCalledWith('alice@example.com');
  });

  it('lists a readable skill without usage with zeros and no last used time', async () => {
    const deps = makeDeps({
      skills: [skill({ name: 'a', path: 'Plugins/Everyone/a' })],
      events: [],
    });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const res = await fetch(`${base}/api/skill-usage`);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.skills).toEqual([
      { name: 'a', description: 'Draft an RFI', path: 'Plugins/Everyone/a', people: 0, uses: 0 },
    ]);
  });

  it('answers an empty list for a caller who can read no skill', async () => {
    const deps = makeDeps({ skills: [], events: [load('Plugins/Everyone/a', NOW - DAY)] });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const res = await fetch(`${base}/api/skill-usage`);
    expect(res.status).toBe(200);
    expect((await res.json()).skills).toEqual([]);
  });

  it("answers in the catalog order; ranking is the client's job", async () => {
    const deps = makeDeps({
      skills: [
        skill({ name: 'a', path: 'P/a' }),
        skill({ name: 'm', path: 'P/m' }),
        skill({ name: 'z', path: 'P/z' }),
      ],
      // z has the most usage and must not jump to the front.
      events: [load('P/z', NOW - 3000), load('P/z', NOW - 2000, 'u-2', 'k-2'), load('P/a', NOW - 3000)],
    });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const body = await fetch(`${base}/api/skill-usage`).then((r) => r.json());
    expect(body.skills.map((s: { name: string }) => s.name)).toEqual(['a', 'm', 'z']);
  });

  it('carries the declared version, and omits it when the skill declares none', async () => {
    const deps = makeDeps({
      skills: [skill({ name: 'a', path: 'P/a', version: '1.2.0' }), skill({ name: 'b', path: 'P/b' })],
      events: [],
    });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const body = await fetch(`${base}/api/skill-usage`).then((r) => r.json());
    expect(body.skills[0]).toMatchObject({ name: 'a', version: '1.2.0' });
    expect(body.skills[1]).not.toHaveProperty('version');
  });

  it('counts usage end to end: close loads of one credential are one use, with a long gap two', async () => {
    const deps = makeDeps({
      skills: [skill({ name: 'a', path: 'P/a' })],
      // One credential throughout, so only the merge gap can separate the
      // uses: the two close loads are one use, the load two hours before is
      // the second. A different credential would start a use on its own and
      // answer two even with the gap check broken.
      events: [
        load('P/a', NOW - 2 * 60 * 60_000),
        load('P/a', NOW - 3000),
        load('P/a', NOW - 2999),
      ],
    });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const body = await fetch(`${base}/api/skill-usage`).then((r) => r.json());
    expect(body.skills[0]).toMatchObject({ people: 1, uses: 2 });
  });
});

describe('skill usage routes: plugin totals', () => {
  const linked = (name: string) => ({ name, linked: true, granted: true });
  const membership = {
    bySkill: new Map([
      ['Skills/a', [linked('alpha'), linked('beta'), linked('hidden')]],
      ['Skills/b', [linked('alpha')]],
      ['Skills/restricted', [linked('alpha')]],
    ]),
    byPlugin: new Map(['alpha', 'beta', 'empty', 'hidden', 'unknown'].map((name) => [name, { folder: `Plugins/${name}` }])),
    degraded: false,
  };
  const readableFolders = new Map([
    ['Plugins/alpha', true], ['Plugins/beta', true], ['Plugins/empty', true], ['Plugins/hidden', false],
    ['Plugins/hidden/access.md', true],
  ]);

  it('counts each person once across readable skills and includes a shared skill in both readable plugins', async () => {
    const canReadBatch = vi.fn(async () => readableFolders);
    const deps = makeDeps({
      skills: [skill({ path: 'Skills/a' }), skill({ path: 'Skills/b' })],
      events: [
        load('Skills/a', NOW - 3000),
        load('Skills/a', NOW - 2999), // Same skill and credential: part of the same use.
        load('Skills/b', NOW - 2000), // Same person and credential, different skill: another use.
        load('Skills/b', NOW - 1000, 'u-2', 'k-2'),
        load('Skills/restricted', NOW - 1000, 'u-3', 'k-3'),
      ],
      pluginMembership: {
        links: { membership: async () => membership },
        gate: { canReadBatch },
        workspaceId: () => 'default',
      },
    });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const response = await fetch(`${base}/api/skill-usage`);
    expect(response.status).toBe(200);
    const body = await response.json();
    // Hidden and unclassified plugins are absent. No user or credential IDs are returned.
    expect(body.plugins).toEqual([
      { name: 'alpha', people: 2, uses: 3 },
      { name: 'beta', people: 1, uses: 1 },
      { name: 'empty', people: 0, uses: 0 },
    ]);
    expect(canReadBatch).toHaveBeenCalledExactlyOnceWith('default', 'alice@example.com', [
      'Plugins/alpha', 'Plugins/beta', 'Plugins/empty', 'Plugins/hidden', 'Plugins/unknown',
    ]);
    expect(deps.audit.skillEventsSince).toHaveBeenCalledTimes(1);
  });

  it('omits plugin counts when the link index answers degraded, without changing the skill answer', async () => {
    const canReadBatch = vi.fn(async () => readableFolders);
    const deps = makeDeps({
      skills: [skill({ path: 'Skills/a' })],
      events: [load('Skills/a', NOW - 1000)],
      pluginMembership: {
        // A degraded read resolves with empty maps, so the route must ask the
        // flag, not the shape, to keep a degraded read out of the answer.
        links: { membership: async () => ({ ...membership, degraded: true }) },
        gate: { canReadBatch },
        workspaceId: () => 'default',
      },
    });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const response = await fetch(`${base}/api/skill-usage`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).not.toHaveProperty('plugins');
    expect(body.skills).toMatchObject([{ path: 'Skills/a', people: 1, uses: 1 }]);
    expect(canReadBatch).not.toHaveBeenCalled();
  });

  it('omits plugin counts when the link index cannot be read, without changing the skill answer', async () => {
    const canReadBatch = vi.fn(async () => readableFolders);
    const deps = makeDeps({
      skills: [skill({ path: 'Skills/a' })],
      events: [load('Skills/a', NOW - 1000)],
      pluginMembership: {
        links: { membership: async () => { throw new Error('link index unavailable'); } },
        gate: { canReadBatch },
        workspaceId: () => 'default',
      },
    });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const response = await fetch(`${base}/api/skill-usage`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).not.toHaveProperty('plugins');
    expect(body.skills).toMatchObject([{ path: 'Skills/a', people: 1, uses: 1 }]);
    expect(canReadBatch).not.toHaveBeenCalled();
  });
});

describe('skill usage routes: time window', () => {
  it('defaults to 30 days and reports from, to and the retention', async () => {
    const deps = makeDeps({ skills: [], events: [] });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const res = await fetch(`${base}/api/skill-usage`);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.days).toBe(30);
    expect(new Date(body.to).getTime()).toBe(NOW);
    expect(new Date(body.from).getTime()).toBe(NOW - 30 * DAY);
    expect(body.retentionDays).toBe(90);
    expect(deps.audit.skillEventsSince).toHaveBeenCalledWith(new Date(NOW - 30 * DAY), new Date(NOW));
  });

  it('honours a days other than the default, and reports a retention shorter than the window as it is', async () => {
    const deps = makeDeps({ skills: [], events: [], retentionDays: 14 });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const res = await fetch(`${base}/api/skill-usage?days=90`);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ days: 90, retentionDays: 14 });
    expect(new Date(body.from).getTime()).toBe(NOW - 90 * DAY);
    expect(deps.audit.skillEventsSince).toHaveBeenCalledWith(new Date(NOW - 90 * DAY), new Date(NOW));
  });

  it('reports a null retention when the audit log keeps events without limit', async () => {
    const deps = makeDeps({ skills: [skill({ path: 'P/a' })], events: [], retentionDays: null });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const res = await fetch(`${base}/api/skill-usage`);
    expect(res.status).toBe(200);
    expect((await res.json()).retentionDays).toBeNull();
  });

  it('answers 400 for a days of 0, 91, 365, negative, fractional or not a number', async () => {
    const deps = makeDeps({ skills: [skill({ path: 'P/a' })], events: [] });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    for (const days of ['0', '91', '365', '-1', '1.5', 'abc']) {
      const res = await fetch(`${base}/api/skill-usage?days=${encodeURIComponent(days)}`);
      expect(res.status, `days=${days}`).toBe(400);
      expect(await res.json()).toEqual({ error: 'days must be an integer from 1 to 90' });
    }
    expect(deps.skills.listSkills).not.toHaveBeenCalled();
    expect(deps.audit.skillEventsSince).not.toHaveBeenCalled();
  });
});

describe('skill usage routes: no personal data', () => {
  it('shows counts only: no person, key, connection or page of any event reaches the answer', async () => {
    const deps = makeDeps({
      skills: [skill({ name: 'a', path: 'P/a' })],
      events: [
        load('P/a', NOW - DAY, '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'),
        load('P/a', NOW - DAY, '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333'),
      ],
    });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const body = await fetch(`${base}/api/skill-usage`).then((r) => r.json());
    expect(body.skills[0]).toMatchObject({ people: 1 });
    const flat = JSON.stringify(body);
    expect(flat).not.toContain('11111111');
    expect(flat).not.toContain('22222222');
    expect(flat).not.toContain('33333333');
    expect(Object.keys(body.skills[0]).sort()).toEqual(
      ['description', 'name', 'path', 'people', 'uses'].sort(),
    );
  });
});

describe('skill usage routes: degraded sources', () => {
  it('answers 503 when the skill catalog cannot be read', async () => {
    const deps = makeDeps({ skills: undefined as unknown as SkillSummary[] });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const res = await fetch(`${base}/api/skill-usage`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'The skill usage numbers are not available right now' });
  });

  it('answers 503 when the audit log cannot be read', async () => {
    const deps = makeDeps({ skills: [skill({ path: 'P/a' })], events: 'fail' });
    const base = await listen(makeApp(deps, { as: 'alice@example.com' }));
    const res = await fetch(`${base}/api/skill-usage`);
    expect(res.status).toBe(503);
    // Every answer of this route carries the marker, so the browser can
    // exempt this deliberate 503 from the maintenance-overlay signal.
    expect(res.headers.get('x-hexis-skill-usage')).toBe('result');
  });
});

describe('skill usage routes: credentials', () => {
  it('refuses a request without a credential', async () => {
    const deps = makeDeps({ skills: [skill({ path: 'P/a' })], events: [] });
    const base = await listen(makeApp(deps));
    const res = await fetch(`${base}/api/skill-usage`);
    expect(res.status).toBe(401);
    expect(deps.skills.listSkills).not.toHaveBeenCalled();
  });
});

/**
 * The mount pattern of create-core-server: both routers under `/api`, behind
 * the session gate. A skill named `usage` must still be reachable at
 * `/api/skills/usage` (the reason the route does not live under
 * `/api/skills/`, where `GET /api/skills/:name` would swallow it).
 */
describe('skill usage routes: mount beside the skill catalog', () => {
  it('keeps GET /api/skills/usage answering beside the usage route', async () => {
    const usageDeps = makeDeps({ skills: [], events: [] });
    const skills = {
      listSkills: vi.fn(async () => [skill({ name: 'usage', path: 'P/usage' })]),
      getSkill: vi.fn(async () => ({ ok: true, kind: 'skill', skill: { name: 'usage' } })),
    } as unknown as ISkillService;
    const app = express();
    app.use((req, _res, next) => {
      req.userId = 'u-alice';
      req.userEmail = 'alice@example.com';
      next();
    });
    app.use('/api', createSkillUsageRoutes(usageDeps));
    app.use('/api', createSkillsRoutes(skills, { defaultWorkspaceId: () => 'ws' }));
    const base = await listen(app);
    const usage = await fetch(`${base}/api/skill-usage`);
    expect(usage.status).toBe(200);
    const byName = await fetch(`${base}/api/skills/usage`);
    expect(byName.status).toBe(200);
  });
});
