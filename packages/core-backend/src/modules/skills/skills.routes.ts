import express from 'express';
import '../auth/index.js'; // Express Request.userId / userEmail augmentation
import type { KbContext } from '../../shared/kb-context.js';
import type { IPendingSkillService, ISkillService, PluginMembership } from './skills.contract.js';
import type { IAllowedToolsChecker } from './allowed-tools-check.js';

/** The slice of the plugin link index this surface reads — see `PluginLinkIndex`. */
export interface SkillMembershipSource {
  membership(): Promise<{
    bySkill: Map<string, PluginMembership[]>;
    byPlugin: Map<string, { folder: string }>;
  }>;
}

/** The one access verdict this surface needs: may the caller read a path on the default branch? */
export interface SkillMembershipGate {
  canReadBatch(workspaceId: string, userEmail: string, paths: string[]): Promise<Map<string, boolean>>;
}

/**
 * Browser-facing (JWT) skill routes for the `/`-command menu, mounted behind
 * `authMiddleware`. Backed by the SAME `SkillService` as the agent tool surface,
 * so discovery, default-branch pinning, and per-user `canRead` filtering live
 * ONCE — the frontend never re-implements skill discovery or bypasses access.
 *
 *   GET /api/skills            → { skills: SkillSummary[] }   (filtered to this user,
 *                                                              each with its `plugins`)
 *   GET /api/skills/pending    → { skills: PendingSkill[] }   (proposed, not released)
 *   GET /api/skills/:name      → GetSkillResult               (body + files)
 *   GET /api/skills/:name?file=… → GetSkillResult             (a bundled file's content)
 *
 * `plugins` is decorated HERE, not in the catalog: the catalog is what agents
 * load by name and it stays plugin-unaware; the browser is the surface that
 * groups skills by plugin. Optional dependency, so a host without the link
 * index gets undecorated summaries rather than a 500.
 */
export function createSkillsRoutes(
  skillService: ISkillService,
  /** The released branch's clone — where the discoverability verdicts are read. */
  kb: Pick<KbContext, 'defaultWorkspaceId'> & Partial<Pick<KbContext, 'kbDirName'>>,
  pendingSkills?: IPendingSkillService,
  links?: SkillMembershipSource,
  /**
   * With `links`: the memberships a caller sees name only plugins they may
   * DISCOVER (read the plugin's access.md — the plugin index's own listing
   * verdict), so this surface never reveals a plugin `/api/plugins` omits.
   */
  gate?: SkillMembershipGate,
  /**
   * When given, a loaded skill carries `warnings` for `allowed-tools` entries
   * that name no tool the caller can see — the same list `get_skill` returns,
   * so the skill page can say so when it opens, not only after a save.
   */
  allowedTools?: IAllowedToolsChecker,
): express.Router {
  const router = express.Router();

  router.get('/skills', async (req, res) => {
    const email = req.userEmail;
    if (!email) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }
    const skills = await skillService.listSkills(email);
    if (!links) {
      res.json({ skills });
      return;
    }
    let bySkill: Map<string, PluginMembership[]>;
    // Fail closed: memberships without a gate to judge them by name nothing.
    let discoverable: (plugin: string) => boolean = () => false;
    try {
      const membership = await links.membership();
      bySkill = membership.bySkill;
      if (gate) {
        const folders = [...membership.byPlugin.entries()];
        const verdicts = folders.length
          ? await gate.canReadBatch(
              kb.defaultWorkspaceId(),
              email,
              folders.map(([, p]) => `${p.folder}/access.md`),
            )
          : new Map<string, boolean>();
        const visible = new Set(folders.filter(([, p]) => verdicts.get(`${p.folder}/access.md`) === true).map(([name]) => name));
        discoverable = (plugin) => visible.has(plugin);
      }
    } catch {
      bySkill = new Map(); // membership is a decoration; the shelf must not fall with it
    }
    res.json({
      skills: skills.map((s) => ({ ...s, plugins: (bySkill.get(s.path) ?? []).filter((m) => discoverable(m.name)) })),
    });
  });

  /**
   * BEFORE `/skills/:name`, and it has to stay there: Express matches in
   * declaration order, so the parameterised route would otherwise swallow
   * `pending` and answer "no such skill".
   *
   * Optional dependency so a host that composes its own service set gets an
   * empty review shelf rather than a 404 the frontend has to special-case.
   */
  router.get('/skills/pending', async (req, res) => {
    const email = req.userEmail;
    if (!email) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }
    res.json({ skills: pendingSkills ? await pendingSkills.listPendingSkills(email) : [] });
  });

  router.get('/skills/:name', async (req, res) => {
    const email = req.userEmail;
    if (!email) {
      res.status(401).json({ error: 'Unauthenticated' });
      return;
    }
    const file = typeof req.query.file === 'string' ? req.query.file : undefined;
    // `?version=` loads the skill as it was at the commit that declared that
    // version — the same option the agent tool takes.
    const version = typeof req.query.version === 'string' ? req.query.version : undefined;
    const result = await skillService.getSkill(email, req.params.name, file, { version });
    if (!result.ok || result.kind !== 'skill') {
      res.json(result);
      return;
    }
    // Only the CURRENT release names the workspace its files read from, so the
    // skill page reads them there directly instead of opening a workspace
    // first. A versioned read answers an old clone, which is not this
    // workspace, so it names none.
    res.json({
      ...result,
      // Same normalization the service applies: a blank version IS the
      // current read.
      ...(!version?.trim() && kb.kbDirName
        ? { skill: { ...result.skill, workspace: { id: kb.defaultWorkspaceId(), kbDirName: kb.kbDirName } } }
        : {}),
      ...(allowedTools ? { warnings: await allowedTools.check(email, result.skill.allowedTools) } : {}),
    });
  });

  return router;
}
