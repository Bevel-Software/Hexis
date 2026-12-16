import express from 'express';
import { logger } from '../../shared/logging.js';
import '../auth/index.js'; // Express Request.userId / userEmail augmentation
import type { ISkillService, SkillSummary } from './skills.contract.js';
import { computeSkillUsage, type SkillEventRow, type SkillUsageStats } from '../audit/index.js';
import type { SkillMembershipGate, SkillMembershipSource } from './skills.routes.js';

const log = logger('skills');

/**
 * Marks every answer of the usage route as its own, so the browser can tell
 * the route's deliberate 503 (a degraded source) from a reverse proxy
 * answering for a dead backend. Same pattern as the sync route's
 * `X-Hexis-Sync`; a proxy never sets the header.
 */
export const SKILL_USAGE_RESPONSE_HEADER = 'X-Hexis-Skill-Usage';
export const SKILL_USAGE_RESPONSE_MARKER = 'result';

/** The slice of the audit service the usage numbers read. */
export interface SkillUsageAuditSource {
  /** The audit events of the window; the query holds both ends, `from` and `to`. */
  skillEventsSince(from: Date, to: Date): Promise<SkillEventRow[]>;
}

export interface SkillUsageRouteDeps {
  /** The catalog, the same source `GET /api/skills` lists from. */
  skills: Pick<ISkillService, 'listSkills'>;
  /** The audit events of the window. */
  audit: SkillUsageAuditSource;
  /**
   * With it, the answer also totals the usage per plugin. The totals name
   * only plugins the caller can READ (the same verdict `GET /api/plugins`
   * answers with), so a plugin whose folder the caller cannot read reports
   * no count, even when one of its readable skills links usage to it.
   */
  pluginMembership?: {
    links: SkillMembershipSource;
    gate: SkillMembershipGate;
    workspaceId: () => string;
  };
  /** The audit retention in days, or null when events are kept forever. Read per request. */
  retentionDays: () => number | null;
  /** Epoch ms. Overridable so a test can pin the window. */
  now?: () => number;
}

const DAY_MS = 24 * 60 * 60_000;
const DEFAULT_DAYS = 30;
// A wide window makes the audit query read every event of any kind in the
// range, so the cap stays small. The Library reads the 30-day default; the
// bound only limits what one request may ask for.
const MAX_DAYS = 90;

async function pluginUsage(
  { links, gate, workspaceId }: NonNullable<SkillUsageRouteDeps['pluginMembership']>,
  email: string,
  catalog: readonly SkillSummary[],
  events: readonly SkillEventRow[],
  stats: ReadonlyMap<string, SkillUsageStats>,
) {
  const membership = await links.membership();
  // A degraded read serves empty maps as a stand-in. Answering zeros for
  // every plugin off them would dress a broken index up as an unused one,
  // so the totals are omitted, like an index that failed to answer at all.
  if (membership.degraded) throw new Error('the plugin link index is degraded');
  const folders = [...membership.byPlugin];
  if (folders.length === 0) return [];
  // Match GET /api/plugins' canRead verdict, not access to the access.md file.
  const readable = await gate.canReadBatch(workspaceId(), email, folders.map(([, p]) => p.folder));
  const byPlugin = new Map(
    folders.filter(([, p]) => readable.get(p.folder) === true)
      .map(([name]) => [name, { uses: 0, people: new Set<string>() }]),
  );
  const bySkill = new Map<string, { uses: number; people: Set<string> }[]>();
  for (const { path } of catalog) {
    const counted = stats.get(path);
    if (!counted) continue;
    for (const { name } of membership.bySkill.get(path) ?? []) {
      const plugin = byPlugin.get(name);
      if (!plugin) continue;
      plugin.uses += counted.uses;
      const memberships = bySkill.get(path) ?? [];
      memberships.push(plugin);
      bySkill.set(path, memberships);
    }
  }
  for (const { manual, userId } of events) {
    for (const plugin of bySkill.get(manual) ?? []) plugin.people.add(userId);
  }
  return [...byPlugin].map(([name, { uses, people }]) => ({ name, uses, people: people.size }));
}

/**
 * `GET /api/skill-usage`: the usage numbers of every skill the caller can
 * read, for the Library's most-used sort. Mounted under `/api` behind the
 * session gate, at its own path: a path under `/api/skills/` would collide
 * with `GET /api/skills/:name`.
 *
 * Strict everywhere: a failed catalog or audit query answers 503 (a
 * leaderboard with missing skills or false zeros is a wrong answer, not a
 * partial one. The response carries counts only; no person, key, connection
 * or page of an event is named. Plugin counts use the same readable skills,
 * and only readable plugins.
 */
export function createSkillUsageRoutes(deps: SkillUsageRouteDeps): express.Router {
  const router = express.Router();
  const now = deps.now ?? Date.now;

  router.get('/skill-usage', async (req, res) => {
    res.setHeader(SKILL_USAGE_RESPONSE_HEADER, SKILL_USAGE_RESPONSE_MARKER);
    const email = req.userEmail;
    if (!email) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }
    const rawDays = req.query.days;
    let days = DEFAULT_DAYS;
    if (rawDays !== undefined) {
      const parsed = Number(rawDays);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_DAYS) {
        res.status(400).json({ error: 'days must be an integer from 1 to 90' });
        return;
      }
      days = parsed;
    }
    const to = now();
    const from = to - days * DAY_MS;
    let catalog: SkillSummary[];
    let events: SkillEventRow[];
    try {
      catalog = await deps.skills.listSkills(email);
      events = await deps.audit.skillEventsSince(new Date(from), new Date(to));
    } catch (err) {
      log.warn(`skill usage unavailable: ${err instanceof Error ? err.message : String(err)}`);
      res.status(503).json({ error: 'The skill usage numbers are not available right now' });
      return;
    }
    const stats = computeSkillUsage(events);
    // Catalog order: the client ranks the lists it shows.
    const skills = catalog.map((s) => {
      const counted = stats.get(s.path);
      return {
        name: s.name,
        description: s.description,
        path: s.path,
        ...(s.version !== undefined ? { version: s.version } : {}),
        people: counted?.people ?? 0,
        uses: counted?.uses ?? 0,
      };
    });
    const plugins = deps.pluginMembership
      ? await pluginUsage(deps.pluginMembership, email, catalog, events, stats).catch((err) => {
          log.warn(`plugin usage unavailable: ${err instanceof Error ? err.message : String(err)}`);
          return undefined;
        })
      : undefined;
    res.json({
      days,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      retentionDays: deps.retentionDays(),
      skills,
      ...(plugins === undefined ? {} : { plugins }),
    });
  });

  return router;
}
