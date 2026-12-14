/**
 * "What does your team do?" — the one question a new knowledge base's admin
 * is asked after choosing where the knowledge lives, and the pages and skills
 * the answer adds.
 *
 * WHEN IT IS ASKED. Only of an admin, only until somebody has answered, and
 * only while the deployment is still new (`stillNew`): nobody has made a
 * space for the team, or the only spaces are those of a deployment older
 * than spaces and its knowledge folder holds no page (`knowledgeFolderIsNew`,
 * the same check the agent's first-run note makes). A knowledge base that
 * has pages has outgrown starter pages, whoever wrote them. The answer —
 * a pack's id, or `none` for "I'll start from scratch" — is recorded as the
 * deployment setting `starterPack`, and its presence retires the question for
 * good.
 *
 * HOW THE PACK LANDS. In spaces of its own (D126): a Knowledge space named
 * after the pack for its pages (`Sales`), and a Skills and Tools space for
 * its plugin (`Sales Skills and Tools`), both kept by Hexis and owned by the
 * admin who chose the pack. A space of that name the pack made on an earlier,
 * interrupted try is used again. Each space gets ONE commit, authored by that
 * admin ("Add starter pages and skills for Sales"), through the platform's
 * own multi-file write: `LockingFilesystem.writeFiles`, the batch a group
 * rename uses. It takes every path's lock, writes, commits the set as one
 * change and pushes it, and the write gate applies to it as to any write,
 * which the space's owner passes. Nothing is overwritten: a path that already
 * exists when the locks are held is left out of the batch.
 *
 * ONE commit across every replica, too. Before the write the admin takes a
 * CLAIM — a settings row inserted only if absent, so of two admins choosing
 * at once on two replicas the database lets one through and tells the other
 * the pack is being added — and holds it until the answer is recorded, after
 * the write landed. A write that fails releases the claim, so the question
 * is asked again. A claim nobody released within `CLAIM_TTL_MS` was left by
 * a process that died mid-write (a write takes seconds) and is taken over,
 * so one crash never strands the question. A CLAIM IS CHECKED, NOT TRUSTED:
 * a holder that outlived its claim — a clone that took minutes — may find it
 * taken over and the question answered meanwhile, so right before the one
 * effect, with every lock held and nothing written, the holder renews the
 * claim where it still reads as its own — one statement that proves it and
 * gives the effect a whole `CLAIM_TTL_MS` of its own — and checks that
 * nothing is answered (`fence`); the answer is recorded only where none is. The answer itself (`starterPack`)
 * is recorded once the pack is there; should that last step fail, the pack
 * is added all the same — said in the log, answered as the success it is —
 * and the pages close the question from then on.
 *
 * The pack's plugin is RUN BY the admin who applied it, the way a plugin made
 * with "Create a plugin" is run by its creator: its rules name them under
 * read, write and owner (beside the rules the pack ships, which open the
 * plugin to the team), and a pack without a manifest gets the one
 * `renderPluginManifest` writes for any new plugin. A plugin folder that is
 * already there — or another plugin answering to the same name, at any
 * depth, by plugin discovery's own reading of the checkout — is left alone
 * entirely: a pack does not write into somebody else's plugin, and never
 * makes a second plugin with the name of one in a grouping folder. That
 * check and the commit happen under the plugin creation's own identity lock
 * (`PluginProvisionService.withIdentities`), so a creation or a deletion of
 * the same name cannot slip between them.
 */

import path from 'node:path';
import {
  PLUGIN_MANIFEST_FILE,
  isReservedPersonalPluginName,
  pluginManifestName,
  renderPluginManifest,
  type AuthUser,
} from '@bevel-software/platform-shared';
import { logger } from '../../shared/logging.js';
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import type { KbContext } from '../../shared/kb-context.js';
import { workspaceIdForBranch } from '../../shared/workspace-id.js';
import type { IAdminAccessService } from '../admin/index.js';
import type { IAccessControl } from '../access/index.js';
import type { WorkspaceMutex } from '../kb-fs/index.js';
import { withItsId } from '../node-projection/index.js';
import type { IFsProbe, ITreeWalker } from '../../shared/fs.contract.js';
import {
  isUntouchedStarterPage,
  knowledgeFolderIsNew,
  type FirstRunStarter,
  type FirstRunStarterSource,
  type MayRead,
} from '../workspace/index.js';
import {
  NO_STARTER_PACK,
  loadStarterPacks,
  starterPackFiles,
  type StarterPack,
  type StarterPackFile,
} from './starter-packs.js';
import type {
  IStarterPackService,
  PluginIdentityLocks,
  ChosenStarterPack,
  StarterPackApplied,
  StarterPackSettings,
  StarterPackSpace,
  StarterPackSpaces,
  StarterPackWorkspaces,
  StarterPacksAnswer,
} from './onboarding.contract.js';

const log = logger('starter-packs');

/** The deployment setting the choice is recorded in. */
export const STARTER_PACK_SETTING = 'starterPack';
/** The claim held while a choice is written (see the module doc): `<user id> <epoch ms>`. */
export const STARTER_PACK_CLAIM_SETTING = 'starterPackClaim';
/** A claim older than this was left by a process that died mid-write: a write takes seconds, not minutes. */
export const CLAIM_TTL_MS = 10 * 60_000;

/**
 * The catch-all pack, offered as "Something else": its name is that chip's
 * label, so the sentences that would name the team ("for Sales") leave it out.
 */
const CATCH_ALL_PACK = 'general';

export type { ChosenStarterPack, IStarterPackService, StarterPackApplied, StarterPacksAnswer } from './onboarding.contract.js';

/** A refusal the route passes through as its status. */
export class StarterPackError extends VersionControlDomainError {
  constructor(message: string, status: number) {
    super(message, status);
    this.name = 'StarterPackError';
  }
}

export interface StarterPackServiceDeps {
  /** The packs folder (`STARTER_PACKS_DIR`, else the packaged `starter-packs/`). */
  packsDir: string;
  kb: KbContext;
  /** The spaces a pack makes for itself, and finds again. */
  spaces: StarterPackSpaces;
  workspaceService: StarterPackWorkspaces;
  /**
   * Add `files` (workspace-relative paths) to a space's default branch as
   * ONE change by `user`, with `message` as its commit: only the files that
   * are not there yet, so a page someone made a moment ago is never
   * replaced. `before` runs first; when it throws, nothing is written.
   * Answers the paths written.
   */
  writeAbsent: (
    branch: string,
    files: ReadonlyArray<{ path: string; content: string }>,
    user: AuthUser,
    message: string,
    before: () => Promise<void>,
  ) => Promise<string[]>;
  adminAccess: IAdminAccessService;
  /** The claim and the answer (see the module doc). */
  settings: StarterPackSettings;
  /**
   * `canReadBatch`: what the caller may know about at all — which of a
   * pack's pages (see `untouchedPages`), and which pages make the knowledge
   * folder old for them (see `knowledgeIsNew`).
   */
  accessControl: Pick<IAccessControl, 'canReadBatch'>;
  /**
   * Write the rules a pack's plugin starts with on the folder at `folder`
   * (from the root of the repository of the workspace the plugin is written
   * into): the plugin `plugin`, run by `user`, with the rules of the
   * `access.md` the pack ships for it, when it ships one.
   */
  seedPluginRules: (workspaceId: string, user: AuthUser, folder: string, plugin: string, shippedAccess: string | null) => Promise<void>;
  /**
   * The one tree walk and the one probe (see `shared/fs.contract.ts`): the
   * packs folder and a pack's files are listed through them, and so are the
   * knowledge folder `knowledgeIsNew` looks at and the checkout `apply`
   * judges its writes against.
   */
  disk: ITreeWalker & IFsProbe;
  /** The plugin creation's identity lock, held over the name check and the commit of the pack's plugins, and what "a plugin by that name is already there" means. */
  pluginLocks: PluginIdentityLocks;
  /** The SSE bus: `fs-tree-changed` sends every open tree on the branch to fetch again. */
  events?: { emit(event: { kind: 'fs-tree-changed'; workspaceId: string; branch: string }): void };
  /**
   * One choice at a time on this replica: the second of two quick clicks
   * finds the first one's answer recorded. Across replicas the recorded
   * answer itself is the guard (see `choose`). Handed in by the composition
   * root, as every lock a service runs under is.
   */
  choosing: WorkspaceMutex;
}

export class StarterPackService implements IStarterPackService, FirstRunStarterSource {
  constructor(private readonly deps: StarterPackServiceDeps) {}

  /** What the caller is offered, and what was chosen. */
  async status(user: Pick<AuthUser, 'email'>): Promise<StarterPacksAnswer> {
    const [chosen, isAdmin, packs] = await Promise.all([
      this.recordedChoice(),
      this.deps.adminAccess.isAdmin(user.email),
      loadStarterPacks(this.deps.disk, this.deps.packsDir),
    ]);
    const offered = isAdmin && chosen === null && packs.length > 0 && (await this.stillNew(false, user.email));
    const pack = chosen && chosen !== NO_STARTER_PACK ? packs.find((p) => p.id === chosen) : undefined;
    return {
      offered,
      chosen,
      packs: isAdmin ? packs.map(({ id, name, description, order }) => ({ id, name, description, order })) : [],
      chosenPack: pack
        ? { id: pack.id, name: pack.name, firstPagePrompt: pack.firstPagePrompt, ...(await this.packKnowledge(pack, user.email)) }
        : null,
    };
  }

  /**
   * Record `id` as the answer and, for a pack, add what it holds. `none`
   * records the skip and adds nothing. Refused with 403 for a member, 409
   * once the question is no longer asked (answered, or the knowledge base
   * has pages now), 404 for a pack that does not exist.
   */
  async choose(user: AuthUser, id: string): Promise<StarterPackApplied> {
    if (!(await this.deps.adminAccess.isAdmin(user.email))) {
      throw new StarterPackError('Only an admin can add starter pages.', 403);
    }
    return this.deps.choosing.run('starter-pack', async () => {
      /**
       * Every value this call has written as its claim, newest first: the one
       * taken, and each renewal the fence wrote — or may have written, since a
       * renewal whose outcome is unknown is still this call's to release.
       */
      const lease: Lease = { claims: [await this.claim(user)] };
      let pack: StarterPack | null = null;
      let added: AddedPack = { pages: 0, skills: 0, spaces: [] };
      try {
        // Judged UNDER the claim, so an answer another replica recorded and
        // released between this call's start and its claim — a `none`, say
        // — is found here rather than written over with a pack.
        if ((await this.recordedChoice()) !== null) throw alreadyChosen();
        if (!(await this.stillNew(true, user.email))) {
          throw new StarterPackError('This knowledge base already has pages, so starter pages are no longer offered.', 409);
        }
        pack = id === NO_STARTER_PACK ? null : ((await loadStarterPacks(this.deps.disk, this.deps.packsDir)).find((p) => p.id === id) ?? null);
        if (id !== NO_STARTER_PACK && !pack) throw new StarterPackError(`There is no starter pack "${id}".`, 404);
        if (pack) added = await this.apply(user, pack, lease);
        else {
          // The skip is the effect itself: fenced the same way, and recorded
          // only where nothing is answered.
          await this.fence(lease, user);
          if (!(await this.deps.settings.recordIfAbsent(STARTER_PACK_SETTING, id, user.id))) throw alreadyChosen();
        }
      } catch (err) {
        // Refused, or nothing landed: the claim goes, and the question is
        // open again (or answered, as the refusal said).
        await this.release(lease);
        throw err;
      }
      if (pack) {
        // The answer, kept once the pack is there (or committed and waiting
        // on its push) — and only where none is: an answer another replica
        // recorded in the moment since the fence is theirs to keep. Should
        // this fail now, the pack IS added: said in the log, answered as the
        // success it is, and the pages close the question from here on
        // (`knowledgeIsNew`).
        await this.deps.settings
          .recordIfAbsent(STARTER_PACK_SETTING, id, user.id)
          .then((recorded) => {
            if (!recorded) log.error(`starter pack "${id}" was added, but another answer was recorded meanwhile`);
          })
          .catch((err: unknown) => {
            log.error(`starter pack "${id}" was added, but the choice could not be recorded`, { err });
          });
      }
      await this.release(lease);
      if (!pack) return { id, name: null, pages: 0, skills: 0, summary: '', spaces: [] };
      const { pages, skills, spaces } = added;
      return { id: pack.id, name: pack.name, pages, skills, summary: summaryOf(pack, pages, skills), spaces };
    });
  }

  /**
   * The chosen pack as the agent's first-run note needs it, or null: none
   * chosen, or its Knowledge space is not there any more.
   */
  async firstRunStarter(): Promise<FirstRunStarter | null> {
    const chosen = await this.recordedChoice();
    if (!chosen || chosen === NO_STARTER_PACK) return null;
    const pack = (await loadStarterPacks(this.deps.disk, this.deps.packsDir)).find((p) => p.id === chosen);
    if (!pack) return null;
    const space = await this.spaceOf(pack, 'knowledge');
    if (!space) return null;
    const pages = new Map<string, string>();
    for (const page of await this.pagesOf(pack)) pages.set(page.rel, page.content);
    return { name: pack.name, suggestedPages: pack.suggestedPages, space: space.name, branch: space.branch, pages };
  }

  /** The space the pack made for `app`, while it is there under the name the pack gave it and kept by Hexis. */
  private async spaceOf(pack: StarterPack, app: StarterPackSpace['app']): Promise<PackSpace | null> {
    const name = packSpaceNames(pack)[app];
    const found = (await this.deps.spaces.list()).find((space) => space.name.toLowerCase() === name.toLowerCase());
    return found && found.app === app && found.source === 'hexis' && found.defaultBranch ? { name: found.name, branch: found.defaultBranch } : null;
  }

  /**
   * The space the pack writes its `app` content into: the one an earlier try
   * made, or a new one kept by Hexis and owned by `user`. Refused when
   * something else has the name.
   */
  private async packSpace(user: AuthUser, pack: StarterPack, app: StarterPackSpace['app']): Promise<PackSpace> {
    const existing = await this.spaceOf(pack, app);
    if (existing) return existing;
    const name = packSpaceNames(pack)[app];
    const made = await this.deps.spaces.create({ app, name, createdBy: user.id, creatorEmail: user.email });
    if (!made.defaultBranch) throw new StarterPackError(`The space "${name}" could not be made.`, 500);
    return { name: made.name, branch: made.defaultBranch };
  }

  /** Every file of the pack, at its SPACE path: `Sales/About us.md`, `Sales Skills and Tools/sales-starter/plugin.json`. */
  private async filesOf(pack: StarterPack): Promise<StarterPackFile[]> {
    const names = packSpaceNames(pack);
    // The pack's texts name its folders by placeholder; each is the space the folder became.
    const files = await starterPackFiles(this.deps.disk, pack, {
      ...this.deps.kb.layout,
      knowledgeBaseDir: names.knowledge,
      pluginsDir: names.skills,
      skillsDir: names.skills,
    });
    // Each page and skill arrives with its id (D87): written without one,
    // every file of the pack would get a commit of its own right after.
    return files.map((file) => (typeof file.content === 'string' ? { ...file, content: withItsId(insideSpace(file), file.content) } : file));
  }

  /** The recorded answer, read from the database so every replica agrees. */
  private async recordedChoice(): Promise<string | null> {
    return (await this.deps.settings.reload(STARTER_PACK_SETTING)) || null;
  }

  /**
   * Take the claim or be refused: a live one is another admin's choice in
   * flight, here or on another replica. One older than `CLAIM_TTL_MS` was
   * left by a process that died mid-write and is taken over — through the
   * same insert-if-absent, so two take-overs at once still end with one
   * holder.
   */
  private async claim(user: AuthUser): Promise<string> {
    const { settings } = this.deps;
    const value = `${user.id} ${Date.now()}`;
    if (await settings.recordIfAbsent(STARTER_PACK_CLAIM_SETTING, value, user.id)) return value;
    const held = await settings.reload(STARTER_PACK_CLAIM_SETTING);
    const since = Number(held.split(' ').pop());
    if (Number.isFinite(since) && Date.now() - since < CLAIM_TTL_MS) throw beingAdded();
    // The take-over replaces THAT claim, in one statement: two replicas that
    // both read it expired cannot both succeed, since the second finds the
    // first's claim where the expired one was and is refused.
    log.warn('taking over a starter-pack claim nobody released', { held });
    if (await settings.swapIfValue(STARTER_PACK_CLAIM_SETTING, held, value, user.id)) return value;
    // The claim moved under this read: another replica took it over — or
    // its holder finished and released it, and the row is gone. One more
    // try at an empty row before saying a choice is in progress.
    if (await settings.recordIfAbsent(STARTER_PACK_CLAIM_SETTING, value, user.id)) return value;
    throw beingAdded();
  }

  /**
   * THE FENCE before the one effect: that the claim is still this call's,
   * and that nothing has been answered. A claim is a promise with a deadline
   * — one that expired while its holder was still at work (a clone that
   * took minutes) is taken over, and the new holder may answer `none` — so
   * the holder's own word that it holds the claim is checked against the
   * database at the last moment, with every lock held and nothing written.
   *
   * Checked by RENEWING it, in one statement: the claim is replaced with a
   * fresh one of this call's only where it still reads as this call's
   * (`swapIfValue`), which both proves the claim and dates it anew, so the
   * effect that follows has a whole `CLAIM_TTL_MS` before anyone may take
   * the claim over — a commit takes seconds. Refused: nothing lands, and the
   * claim, now a successor's, is left to them.
   *
   * The renewal joins the lease BEFORE it is written: a write whose outcome
   * is unknown (the statement reached the database, its answer did not) may
   * have landed, and a claim this call may have written is this call's to
   * release, or the question would stand closed until it expired.
   */
  private async fence(lease: Lease, user: AuthUser): Promise<void> {
    const held = lease.claims[0]!;
    const renewed = `${user.id} ${Date.now()}`;
    lease.claims.unshift(renewed);
    if (!(await this.deps.settings.swapIfValue(STARTER_PACK_CLAIM_SETTING, held, renewed, user.id))) {
      throw new StarterPackError('Another admin took this choice over while it was in progress; nothing was added. Try again.', 409);
    }
    if ((await this.recordedChoice()) !== null) throw alreadyChosen();
  }

  /**
   * Release one's OWN claim — never a successor's: a claim taken over after
   * it expired is somebody else's now, and a late release must leave it.
   * Whichever of the values this call wrote the row holds is released;
   * each other value is simply not there. One that cannot be released
   * expires on its own.
   */
  private async release(lease: Lease): Promise<void> {
    for (const claim of lease.claims) {
      const released = await this.deps.settings.swapIfValue(STARTER_PACK_CLAIM_SETTING, claim, null, null).catch((err: unknown) => {
        log.error('the starter-pack claim could not be released; it expires on its own', { err });
        return false;
      });
      if (released) return;
    }
  }

  /**
   * Whether the deployment is still new, which is what the question is asked
   * of: nobody has made a space for the team yet (D114: a new deployment has
   * none), or the only ones are the first spaces of a deployment older than
   * spaces and its knowledge folder holds nothing. A personal space is
   * nobody's but its owner's and does not count.
   */
  private async stillNew(clone: boolean, userEmail: string): Promise<boolean> {
    if (!this.deps.kb.isBranchModelConfigured()) return false;
    // A space with the name a pack gives its own does not count either: it
    // is what a try that was interrupted left, and the pack uses it again.
    // Nothing is recorded yet when this is asked, so no pack has landed.
    const ofPacks = new Set(
      (await loadStarterPacks(this.deps.disk, this.deps.packsDir)).flatMap((pack) => Object.values(packSpaceNames(pack))),
    );
    const team = (await this.deps.spaces.list()).filter((space) => space.source !== 'database' && !ofPacks.has(space.name));
    if (team.length === 0) return true;
    if (team.some((space) => space.source !== 'first')) return false;
    return this.knowledgeIsNew(clone, userEmail);
  }

  /**
   * Whether the default branch's knowledge folder is still new. `clone`:
   * whether a knowledge base not checked out yet may be (the choice writes to
   * it, so it must); the status question never clones, and answers "no".
   */
  private async knowledgeIsNew(clone: boolean, userEmail: string): Promise<boolean> {
    const { kb, workspaceService, accessControl, disk } = this.deps;
    if (!kb.isBranchModelConfigured()) return false;
    const workspaceId = kb.defaultWorkspaceId();
    if (!clone && !(await workspaceService.hasBootstrappedWorkspace(workspaceId))) return false;
    const ws = clone ? await workspaceService.getOrCreateForBranch(kb.defaultBranch) : { id: workspaceId };
    const root = await workspaceService.getWorkspacePath(ws.id);
    // As the CALLER may see it: being an admin grants no read of every page,
    // and "offered" or "already has pages" must not tell them of one they
    // may not read. The same gate `start_session`'s first-run note keeps —
    // the knowledge folder itself first, then what is in it.
    const knowledgeDir = kb.layout.knowledgeBaseDir;
    const folder = await accessControl.canReadBatch(ws.id, userEmail, [knowledgeDir]);
    if (folder.get(knowledgeDir) !== true) return false;
    const mayRead: MayRead = async (rels) => {
      const verdicts = await accessControl.canReadBatch(ws.id, userEmail, rels.map((rel) => `${knowledgeDir}/${rel}`));
      return new Map(rels.map((rel) => [rel, verdicts.get(`${knowledgeDir}/${rel}`) === true]));
    };
    // The branch as it is now: its spaces' nodes, so a page written a moment ago counts before git has it.
    const repoDir = path.join(root, kb.kbDirName);
    return knowledgeFolderIsNew(workspaceService.defaultBranchFiles(ws.id, repoDir) ?? disk, repoDir, knowledgeDir, undefined, mayRead);
  }

  /** The pack's pages: its text files for the Knowledge space, each by its path inside that space. Access rules are not pages. */
  private async pagesOf(pack: StarterPack): Promise<Array<{ rel: string; content: string }>> {
    const out: Array<{ rel: string; content: string }> = [];
    for (const file of await this.filesOf(pack)) {
      if (file.root !== 'KnowledgeBase' || typeof file.content !== 'string') continue;
      const rel = insideSpace(file);
      if (path.posix.basename(rel) !== 'access.md') out.push({ rel, content: file.content });
    }
    return out;
  }

  /**
   * What the pack's Knowledge space holds, as the caller may see it: which
   * of the pack's pages are still as it wrote them, and whether anyone wrote
   * a page there. A page the caller may not read is not theirs to know of:
   * it is in neither answer. Never clones.
   */
  private async packKnowledge(pack: StarterPack, userEmail: string): Promise<Pick<ChosenStarterPack, 'space' | 'starterPages' | 'written'>> {
    const { kb, workspaceService, accessControl, disk } = this.deps;
    try {
      const space = await this.spaceOf(pack, 'knowledge');
      if (!space) return { space: null, starterPages: [], written: false };
      const workspaceId = workspaceIdForBranch(space.branch);
      if (!(await workspaceService.hasBootstrappedWorkspace(workspaceId))) return { space: space.name, starterPages: [], written: false };
      const repoDir = path.join(await workspaceService.getWorkspacePath(workspaceId), kb.kbDirName);
      const pages = await this.pagesOf(pack);
      const readable = await accessControl.canReadBatch(
        workspaceId,
        userEmail,
        pages.map((p) => p.rel),
      );
      const mine = pages.filter((page) => readable.get(page.rel) === true);
      const starterPages: string[] = [];
      // The branch as it is now: its spaces' nodes, before git has what was just written.
      const files = workspaceService.defaultBranchFiles(workspaceId, repoDir);
      const read = files ? (file: string) => files.readTextFile(file) : undefined;
      for (const page of mine) {
        if (await isUntouchedStarterPage(path.join(repoDir, ...page.rel.split('/')), page.content, read)) starterPages.push(`${space.name}/${page.rel}`);
      }
      const mayRead: MayRead = (rels) => accessControl.canReadBatch(workspaceId, userEmail, rels);
      const untouched = await knowledgeFolderIsNew(files ?? disk, repoDir, '', new Map(mine.map((page) => [page.rel, page.content])), mayRead);
      return { space: space.name, starterPages, written: !untouched };
    } catch (err) {
      // A courtesy for the first-page step: a space that cannot be read
      // just leaves the step to the tree on screen.
      log.debug('could not tell which starter pages are untouched', {
        error: err instanceof Error ? err.message : String(err),
      });
      return { space: null, starterPages: [], written: false };
    }
  }

  /**
   * Make the pack's spaces and write its absent files into them, one commit
   * a space. `lease` is this call's claim, checked and renewed before
   * anything is made and again at each commit (see `fence`).
   */
  private async apply(user: AuthUser, pack: StarterPack, lease: Lease): Promise<AddedPack> {
    const files = await this.filesOf(pack);
    const pages = files.filter((file) => file.root === 'KnowledgeBase');
    const library = files.filter((file) => file.root !== 'KnowledgeBase');
    const added: AddedPack = { pages: 0, skills: 0, spaces: [] };
    // A space is an effect too: nothing is made for a claim that was taken over.
    await this.fence(lease, user);
    if (pages.length > 0) {
      const space = await this.packSpace(user, pack, 'knowledge');
      const written = await this.writeInto(space, user, pack, lease, async () =>
        pages.map((file) => ({ path: `${this.deps.kb.kbDirName}/${insideSpace(file)}`, content: file.content })),
      );
      added.spaces.push(space.name);
      added.pages = written.filter((p) => path.posix.basename(p) !== 'access.md').length;
    }
    if (library.length > 0) {
      const space = await this.packSpace(user, pack, 'skills');
      // Held from the name check to the commit: the names the pack's plugins
      // would take, on the lock a creation or a deletion of one of them takes.
      const written = await this.deps.pluginLocks.withIdentities(packPluginFolders(library), () =>
        this.writeInto(space, user, pack, lease, (repoDir, workspaceId) => this.plan(user, pack, library, repoDir, workspaceId)),
      );
      added.spaces.push(space.name);
      added.skills = written.filter((p) => path.posix.basename(p) === 'SKILL.md').length;
    }
    return added;
  }

  /**
   * Write the files `planned` answers into `space` as one commit on the
   * branch people read it on, leaving out every path that is already there;
   * resolve to the paths written, from the workspace's root.
   */
  private async writeInto(
    space: PackSpace,
    user: AuthUser,
    pack: StarterPack,
    lease: Lease,
    planned: (repoDir: string, workspaceId: string) => Promise<{ path: string; content: string | Buffer }[]>,
  ): Promise<string[]> {
    const { kb, workspaceService } = this.deps;
    const ws = await workspaceService.getOrCreateForBranch(space.branch);
    const basePath = await workspaceService.getWorkspacePath(ws.id);
    const writes = await planned(path.join(basePath, kb.kbDirName), ws.id);
    if (writes.length === 0) return [];
    // A pack holds text only. One change for the whole space: its nodes, and one commit.
    const texts = writes.map((w) => ({ path: w.path, content: typeof w.content === 'string' ? w.content : w.content.toString('utf-8') }));
    // First that this call may still add anything at all (a check that
    // throws refuses the whole batch untouched), then only what is absent.
    const written = await this.deps.writeAbsent(space.branch, texts, user, commitSubjectOf(pack), () => this.fence(lease, user));
    if (written.length > 0) {
      // The plugin's rules joined the access model with the commit.
      this.deps.events?.emit({ kind: 'fs-tree-changed', workspaceId: ws.id, branch: space.branch });
    }
    return written;
  }

  /**
   * The batch for the pack's Skills and Tools space, workspace-relative:
   * every file, with each plugin the pack carries made the admin's (see the
   * module doc), or left out whole when a plugin by that name is already
   * there: a folder of that name at the top of the space, whatever it holds,
   * or a plugin of any Skills and Tools space that answers to the same slug
   * (the catalogue would show two plugins of one name, and a grant would
   * reach the wrong one). Refused outright when a space could not be read: a
   * name cannot be proved free over a hole.
   */
  private async plan(
    user: AuthUser,
    pack: StarterPack,
    files: StarterPackFile[],
    repoDir: string,
    /** The workspace the pack is written into. */
    workspaceId: string,
  ): Promise<{ path: string; content: string | Buffer }[]> {
    const { kbDirName } = this.deps.kb;
    const existingFolders = await folderNames(this.deps.disk, repoDir);
    const writes: { path: string; content: string | Buffer }[] = [];
    const plugins = new Map<string, StarterPackFile[]>();
    for (const file of files) {
      if (file.root !== 'Plugins') {
        writes.push({ path: `${kbDirName}/${insideSpace(file)}`, content: file.content });
        continue;
      }
      const folder = pluginFolderOf(file);
      plugins.set(folder, [...(plugins.get(folder) ?? []), file]);
    }
    for (const [folder, pluginFiles] of plugins) {
      const slug = pluginManifestName(folder);
      if (isReservedPersonalPluginName(folder)) {
        log.warn(`starter pack "${pack.id}": "${folder}" is a personal folder's name — plugin skipped.`);
        continue;
      }
      const taken =
        existingFolders.find((name) => name.toLowerCase() === folder.toLowerCase() || pluginManifestName(name) === slug) ??
        (await this.deps.pluginLocks.pluginNamed(folder));
      if (taken) {
        log.info(`starter pack "${pack.id}": a plugin "${taken}" is already there — its files are left as they are.`);
        continue;
      }
      let shippedAccess: string | null = null;
      let hasManifest = false;
      for (const file of pluginFiles) {
        const rel = insideSpace(file);
        if (rel === `${folder}/access.md`) {
          shippedAccess = typeof file.content === 'string' ? file.content : null;
          continue;
        }
        if (rel === `${folder}/${PLUGIN_MANIFEST_FILE}`) hasManifest = true;
        writes.push({ path: `${kbDirName}/${rel}`, content: file.content });
      }
      // The rules before the files: the admin runs the plugin, and the rules
      // the pack ships (which open it to the team) are brought in beside theirs.
      await this.deps.seedPluginRules(workspaceId, user, folder, slug, shippedAccess);
      if (!hasManifest) writes.push({ path: `${kbDirName}/${folder}/${PLUGIN_MANIFEST_FILE}`, content: renderPluginManifest(folder) });
    }
    return writes;
  }
}

/** One of a pack's spaces: its name, and the branch people read it on, as a branch reference. */
interface PackSpace {
  name: string;
  branch: string;
}

/** What a choice added: the pages and skills that were absent, and the spaces they went into. */
interface AddedPack {
  pages: number;
  skills: number;
  spaces: string[];
}

/**
 * The names of the spaces a pack makes (D126): its Knowledge space is named
 * after the pack, its Skills and Tools space after that. The catch-all pack
 * has no team to name, so its spaces are the team's.
 */
export function packSpaceNames(pack: Pick<StarterPack, 'id' | 'name'>): Record<StarterPackSpace['app'], string> {
  const base = pack.id === CATCH_ALL_PACK ? 'Team' : pack.name;
  return { knowledge: base, skills: `${base} Skills and Tools` };
}

/** A pack file's path inside its space: its space path without the space's name. */
function insideSpace(file: StarterPackFile): string {
  return file.repoPath.slice(file.repoPath.indexOf('/') + 1);
}

/** One call's claim over time: every value it wrote as the claim, newest first (see `fence`, `release`). */
interface Lease {
  claims: string[];
}

function alreadyChosen(): StarterPackError {
  return new StarterPackError('Starter pages were already chosen for this knowledge base.', 409);
}

function beingAdded(): StarterPackError {
  return new StarterPackError('Starter pages are being added right now. Try again in a moment.', 409);
}

/** The plugin folder (the first part of its path inside the space) a pack's plugin file belongs to. */
function pluginFolderOf(file: StarterPackFile): string {
  return insideSpace(file).split('/')[0]!;
}

/** The plugin folders a pack carries, each once. */
function packPluginFolders(files: StarterPackFile[]): string[] {
  return [...new Set(files.filter((f) => f.root === 'Plugins').map((f) => pluginFolderOf(f)))];
}

/** The commit's subject: "Add starter pages and skills for Sales". */
export function commitSubjectOf(pack: Pick<StarterPack, 'id' | 'name'>): string {
  return pack.id === CATCH_ALL_PACK ? 'Add starter pages and skills' : `Add starter pages and skills for ${pack.name}`;
}

/** "Added 4 pages and 1 skill for Sales." */
export function summaryOf(pack: Pick<StarterPack, 'id' | 'name'>, pages: number, skills: number): string {
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const parts = [pages > 0 ? count(pages, 'page') : null, skills > 0 ? count(skills, 'skill') : null].filter(Boolean);
  if (parts.length === 0) return 'Everything in this pack was already here.';
  return `Added ${parts.join(' and ')}${pack.id === CATCH_ALL_PACK ? '' : ` for ${pack.name}`}.`;
}

/** The folders in `dir`, by name; none when it is not there. A folder that cannot be listed is the error: a name cannot be proved free over a hole. */
async function folderNames(disk: IFsProbe, dir: string): Promise<string[]> {
  return ((await disk.listDir(dir)) ?? []).filter((e) => e.isDirectory()).map((e) => e.name);
}
