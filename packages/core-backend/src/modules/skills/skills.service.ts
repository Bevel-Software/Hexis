import path from 'node:path';
import { logger } from '../../shared/logging.js';

const log = logger('skills');
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';
import type { WorkspaceService } from '../workspace/index.js';
import type { KbContext } from '../../shared/kb-context.js';
import type { IAccessControl } from '../access/index.js';
import { personalPluginFolderOf } from '@bevel-software/platform-shared';
import { extractFrontmatter, resolveDeclaredId, dedupeById } from '../../shared/frontmatter-id.js';
import { isAbsence, type IgnoreRules, type ITreeWalker } from '../../shared/fs.contract.js';
import { TtlCache } from '../../shared/ttl-cache.js';
import { InvalidationRelay } from '../../shared/invalidation-relay.js';
import type { ISignal } from '../../contracts/state/index.js';
import { branchForWorkspaceId, gitBranchOf, repositoryKeyOfBranch, PRIMARY_REPOSITORY_KEY } from '../../shared/workspace-id.js';
import { openTree, type ReleasedPlaces, type SkillsSpace } from '../spaces/index.js';
import type { PersonalSkill, PersonalSkills } from './personal-skills.js';
import type {
  GetSkillOptions,
  ISkillService,
  ListSkillsOptions,
  GetSkillResult,
  Skill,
  SkillHistorySource,
  SkillSummary,
} from './skills.contract.js';

/** A bundled file read from the repository through a link: refused, as a checkout's read refuses it. */
class LinkNotRead extends Error {
  constructor() {
    super('a path through a link is not read');
    this.name = 'LinkNotRead';
  }
}

const CACHE_TTL_MS = 60_000;

/**
 * How far back a `version` is looked for: commits of the skill's `SKILL.md`,
 * newest first. Bounded because each commit costs one read of the file at
 * that commit; a skill's own history is short, and a version older than two
 * hundred edits of one file is one nobody is going to ask an agent for.
 */
const VERSION_HISTORY_LIMIT = 200;

interface ParsedSkill {
  /** `path` is the catalogue path: what an agent passes to the file tools. */
  summary: SkillSummary;
  body: string;
  allowedTools?: string[];
  /** Catalogue paths of the bundled files. */
  files: string[];
  /** Where the skill was read from. Every later question about it is asked there. */
  home: SkillHome;
}

/**
 * The tree one skill was scanned out of. A catalog can hold skills of
 * several repositories, one per Skills & Tools space, so the workspace
 * rides on the skill, not on the catalog.
 */
interface SkillHome {
  wsId: string;
  /** The repository folder of that workspace. */
  kbRoot: string;
  files: CatalogFiles;
  /** The skill's folder from the repository's root; `''` when the repository itself is the skill. */
  folder: string;
  /** The name of the space it is in. */
  space: string;
}

/** One tree to scan: a workspace, and how its files are read. */
type ScanTree = Pick<SkillHome, 'wsId' | 'kbRoot' | 'files'>;

/** `rel` below `folder`, where `''` is the root. */
const below = (folder: string, rel: string): string => (folder === '' ? rel : rel === '' ? folder : `${folder}/${rel}`);

/** How a tree's files are read: walked, and a file's bytes. */
interface CatalogFiles {
  walker: ITreeWalker;
  read(abs: string): Promise<Buffer>;
  /**
   * For a catalog scanned from the repository: a bundled file's text at the
   * same commit the catalog was scanned at, refused through a link as the
   * workspace's reads refuse one. Absent for a clone, whose files the
   * workspace service reads.
   */
  readPinned?(abs: string): Promise<string>;
}

/**
 * One catalog's skills. Each carries where it was read from (`home`), because
 * every later question — may this caller read the skill, what does its
 * folder contain, what is in its history — has to be asked of the SAME tree
 * the skill was scanned out of, never of whichever branch happens to be the
 * default.
 */
interface Catalog {
  skills: ParsedSkill[];
  /**
   * Folder digests computed out of THIS catalog's clone, by skill folder —
   * filled lazily by `digestOf`, so it lives exactly as long as the catalog
   * does. On the released catalog that is the cache's TTL (and a merge to
   * default drops both together); on a branch catalog, which is never cached,
   * it is one call.
   */
  digests: Map<string, Promise<string | null>>;
}

/**
 * Reads skills from the DEFAULT-branch workspace, so the catalog is one global,
 * released set. Results are cached briefly and on a merge to default the cache
 * should be dropped via `invalidate()`.
 *
 * A caller may instead NAME a branch (`branch` on either method) and read the
 * skills as they are on that draft — what an agent needs to try a skill it has
 * just written, before anyone has approved it. That read is deliberately
 * austere: no cache (the draft changes under the agent's own hands), access
 * judged in that branch's own clone with that branch's rules, a 404 for a
 * branch nobody pushed, and everything the default branch does not already
 * serve marked `unmerged` — with one line at the top of a body saying it is
 * not approved.
 */
export class SkillService implements ISkillService {
  private readonly cache: TtlCache<Catalog>;
  /**
   * Where a `version` is read from — git, attached by the composition root
   * once the git service exists (it is built after this one). Without it a
   * `version` cannot be answered and is reported as not found, listing none.
   */
  private history: SkillHistorySource | null = null;

  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly accessControl: IAccessControl,
    private readonly kb: KbContext,
    private readonly disk: ITreeWalker,
    now: () => number = Date.now,
    /** The deployment's signal, so a drop made on one server-worker reaches the others' copies. Absent: this copy only. */
    signal?: ISignal,
  ) {
    this.cache = new TtlCache(CACHE_TTL_MS, now);
    this.dropped = new InvalidationRelay<null>(
      signal,
      { name: 'skill-catalog-dropped' },
      () => this.invalidateLocal(),
      () => this.invalidateLocal(),
    );
  }

  /** Tells the other server-workers when this one drops the catalog. */
  private readonly dropped: InvalidationRelay<null>;

  /** Reads a person's own skills. Until told: nobody has any. */
  private personal: Pick<PersonalSkills, 'of'> | null = null;

  /** Which spaces hold skills. Until told: none. */
  private places: Pick<ReleasedPlaces, 'skillsSpaces'> = { skillsSpaces: () => [] };

  /**
   * Say where the Skills & Tools spaces are. The spaces are built after this
   * service, so the composition root hands them over here.
   */
  setSpaces(places: Pick<ReleasedPlaces, 'skillsSpaces'>): void {
    this.places = places;
  }

  private get kbDirName(): string {
    return this.kb.kbDirName;
  }

  /** Attach the history source a `version` is answered from. */
  setHistory(history: SkillHistorySource): void {
    this.history = history;
  }

  /** Drop the catalog, on this server-worker and on every other. For the code that made it stale. */
  invalidate(): void {
    this.invalidateLocal();
    this.dropped.announce(null);
  }

  /** Drop this server-worker's copy only. For a listener that already runs on every worker. */
  invalidateLocal(): void {
    this.cache.invalidate();
  }

  /** Attach the reader of a person's own skills, in their personal space. */
  setPersonal(personal: Pick<PersonalSkills, 'of'>): void {
    this.personal = personal;
  }

  /**
   * The caller's own skills, from their personal Skills & Tools space,
   * inside the connection's skills. They are on no branch, so a read of a
   * draft has none. A reader that fails answers none: the shared catalogue
   * is still served.
   */
  private async ownSkills(userEmail: string | undefined, options: { branch?: string; within?: (path: string) => boolean }): Promise<PersonalSkill[]> {
    if (!this.personal || !userEmail || options.branch?.trim()) return [];
    const mine = await this.personal.of(userEmail).catch((err: unknown) => {
      log.warn('the personal skills could not be read and are left out:', { err });
      return [];
    });
    const within = options.within;
    return within ? mine.filter((skill) => within(skill.summary.path)) : mine;
  }

  async listSkills(userEmail?: string, options: ListSkillsOptions = {}): Promise<SkillSummary[]> {
    const { catalog, branch } = await this.catalogFor(options.branch);
    const readable = userEmail ? await this.readableSkills(catalog, userEmail) : catalog.skills;
    const within = options.within;
    const visible = within ? readable.filter((s) => within(s.summary.path)) : readable;
    if (branch === undefined) {
      // A shared skill takes the name from a personal one, as it always has.
      const shared = new Set(visible.map((s) => s.summary.name));
      const own = (await this.ownSkills(userEmail, options)).filter((skill) => !shared.has(skill.summary.name));
      return [...visible.map((s) => s.summary), ...own.map((skill) => skill.summary)];
    }
    // Marking reads both copies of a folder, so it happens only here, on a
    // branch read that asked for it — the released catalog every other surface
    // takes never pays for it. The released catalog is resolved ONCE for the
    // whole listing: per skill, a cold cache would start one scan of the
    // default branch per skill.
    const released = await this.defaultCatalog();
    return Promise.all(
      visible.map(async (s) =>
        (await this.differs(released, catalog, s)) ? { ...s.summary, unmerged: true as const, branch } : s.summary,
      ),
    );
  }

  async getSkill(
    userEmail: string,
    name: string,
    file?: string,
    options: GetSkillOptions = {},
  ): Promise<GetSkillResult> {
    if (!isSafeSkillName(name)) return { ok: false, error: 'not_found' };
    const { catalog, branch } = await this.catalogFor(options.branch);
    // Every skill of that name — one per owner at most (see `inCatalogOrder`) —
    // inside the connection's skills; outside them is not there, for this
    // connection.
    const named = catalog.skills.filter(
      (s) => s.summary.name === name && (!options.within || options.within(s.summary.path)),
    );
    // A skill the branch deleted is not a skill as far as this answer goes:
    // the same `not_found` a name nobody ever used gets. On the released
    // catalogue the caller's own skill of that name answers.
    if (named.length === 0) return (await this.serveOwn(userEmail, name, file, options)) ?? { ok: false, error: 'not_found' };

    // Through `readable`, not a bare `canRead`: the two gates must never
    // disagree. `canRead` reads a file's own frontmatter rules off disk on
    // every call while `canReadBatch` resolves them through a per-workspace
    // memo, so the same skill at the same instant could be loadable by name
    // and absent from the listing — an author who writes a skill and then
    // lists them not seeing their own work, and an agent discovering by
    // listing unable to find a skill it could load. One resolver, one answer.
    //
    // The price of the shared gate is that this path now reads through that
    // memo rather than off disk, so a SKILL.md that rewrites its own `read:`
    // rules would be authorized against the previous verdict until the memo
    // expires. It is not: `registerCatalogCacheInvalidation` drops the gate on
    // the same default-branch signal that drops this catalog, so the listing
    // and the load are refreshed by one event or by neither. A branch read
    // caches no catalog of its own, so the same pair of gates still answers
    // for it — in that branch's workspace, where its own rules live.
    const [found] = await this.readableSkills(catalog, userEmail, named);
    if (!found) {
      // On the default branch: `forbidden` — the skill is released, everyone
      // knows the catalog has it, and naming the refusal is what sends the
      // caller to ask for access.
      //
      // On a draft: the same answer a name nobody ever used gets. A skill
      // being written on a branch the caller cannot read there is one they
      // must not learn exists either, and the listing already hides it — a
      // load that answered `forbidden` would confirm it by the back door.
      //
      // A shared skill the caller may not read does not take the name from
      // their own: theirs answers.
      return (await this.serveOwn(userEmail, name, file, options)) ?? { ok: false, error: branch === undefined ? 'forbidden' : 'not_found' };
    }

    const result = await this.serve(catalog, found, name, file, options.version);
    if (branch === undefined || !result.ok) return result;
    // The mark and the line say "nobody approved this", so they go on exactly
    // what the default branch does not already serve. A skill the branch never
    // touched IS the released one — read through a draft's clone, but the same
    // bytes — and claiming otherwise would teach agents to ignore the warning.
    if (!(await this.differs(await this.defaultCatalog(), catalog, found))) return result;
    return asUnmerged(result, branch);
  }

  /**
   * The caller's own skill of this name, from their personal space: the
   * skill, or one of its files. Null when they have none of that name. A
   * personal space keeps versions of each file, not of a skill: a `version`
   * other than the one the skill declares now is answered as not found.
   */
  private async serveOwn(userEmail: string, name: string, file: string | undefined, options: GetSkillOptions): Promise<GetSkillResult | null> {
    const found = (await this.ownSkills(userEmail, options)).find((skill) => skill.summary.name === name);
    if (!found) return null;
    const wanted = options.version?.trim();
    if (wanted !== undefined && wanted.length > 0 && wanted !== found.summary.version) {
      return { ok: false, error: 'version_not_found', versions: found.summary.version ? [found.summary.version] : [] };
    }
    if (file === undefined) {
      return { ok: true, kind: 'skill', skill: { ...found.summary, body: found.body, allowedTools: found.allowedTools, files: [...found.files] } };
    }
    if (!isSafeRelFile(file)) return { ok: false, error: 'invalid_file' };
    const content = found.read(file);
    if (content === null) return { ok: false, error: 'not_found' };
    return { ok: true, kind: 'file', file: { name, file, path: `${found.summary.path}/${file}`, content } };
  }

  /**
   * The skill (or the one bundled file, or the copy a `version` names) out of
   * the catalog it was found in. Everything the caller is allowed to see has
   * been settled by `getSkill`; this only reads.
   */
  private async serve(
    catalog: Catalog,
    found: ParsedSkill,
    name: string,
    file: string | undefined,
    version: string | undefined,
  ): Promise<GetSkillResult> {
    // A version other than the one on disk now is read out of history —
    // after the access check above, which is the caller's access to the skill
    // as it is now. The version on disk IS the latest, whatever it is called,
    // so asking for it by name answers from disk like asking for nothing.
    const wanted = version?.trim();
    if (wanted !== undefined && wanted.length > 0 && wanted !== found.summary.version) {
      return this.getSkillAtVersion(found, name, wanted, file);
    }

    if (file !== undefined) {
      if (!isSafeRelFile(file)) return { ok: false, error: 'invalid_file' };
      const listedPath = `${found.summary.path}/${file}`;
      // Only a file the catalog LISTS is served: the listing already applied
      // the ignore rules, so a path that is not in it is one they hid.
      if (!found.files.includes(listedPath)) return { ok: false, error: 'not_found' };
      // Read where the skill lives: its own repository, at the path from its root.
      const { home } = found;
      const repoPath = below(home.folder, file);
      try {
        // A catalog read from the repository serves its files from the same
        // commit as the skill it listed, never from a newer tip.
        const content = home.files.readPinned
          ? await home.files.readPinned(path.join(home.kbRoot, ...repoPath.split('/')))
          : await this.workspaceService.readFile(home.wsId, `${this.kbDirName}/${repoPath}`);
        return { ok: true, kind: 'file', file: { name, file, path: listedPath, content } };
      } catch (err) {
        // From the repository, only a file that is not there or a path through
        // a link is not found: a git or object failure is said, never taken for
        // a missing file. (The checkout's read answers as it always has.)
        if (home.files.readPinned && !isAbsence(err) && !(err instanceof LinkNotRead)) throw err;
        return { ok: false, error: 'not_found' };
      }
    }

    const skill: Skill = {
      ...found.summary,
      body: found.body,
      allowedTools: found.allowedTools,
      files: found.files,
    };
    return { ok: true, kind: 'skill', skill };
  }

  // --- internal ---------------------------------------------------------------

  /**
   * The skill as it was at the most recent commit of `wsId`'s clone whose
   * `SKILL.md` declared `wanted` — the default branch's history, or a named
   * branch's own — walking that file's history newest first,
   * so a version that was published, superseded and republished answers with
   * its latest copy. Every version the walk met is collected on the way, so
   * a miss can say what there is to ask for.
   *
   * The bundled files come from the tree at that commit, without the ignore
   * rules the live listing applies (those are the rules in force NOW, about a
   * tree that was different then); `SKILL.md` itself is left out as always.
   */
  private async getSkillAtVersion(
    found: ParsedSkill,
    name: string,
    wanted: string,
    file: string | undefined,
  ): Promise<GetSkillResult> {
    if (file !== undefined && !isSafeRelFile(file)) return { ok: false, error: 'invalid_file' };
    const history = this.history;
    if (!history) return { ok: false, error: 'version_not_found', versions: [] };
    // History is the repository's: asked with paths from its root, answered with catalogue paths.
    const { wsId, folder } = found.home;
    const skillMd = below(folder, 'SKILL.md');
    const listed = (repoPath: string) => below(found.summary.path, folder === '' ? repoPath : repoPath.slice(folder.length + 1));
    const versions: string[] = [];
    const seen = new Set<string>();
    const shas = await history.pathHistory(wsId, 'HEAD', skillMd, VERSION_HISTORY_LIMIT);
    for (const sha of shas) {
      const raw = await history.readFileAtRef(wsId, sha, skillMd);
      if (raw === null) continue;
      const fm = parseSkillFrontmatter(raw);
      if (fm.version === undefined) continue;
      if (!seen.has(fm.version)) {
        seen.add(fm.version);
        versions.push(fm.version);
      }
      if (fm.version !== wanted) continue;

      const files = (await history.listFilesAtRef(wsId, sha, folder || '.'))
        .filter((p) => p !== skillMd)
        .sort();
      if (file !== undefined) {
        const repoPath = below(folder, file);
        if (!files.includes(repoPath)) return { ok: false, error: 'not_found' };
        const content = await history.readFileAtRef(wsId, sha, repoPath);
        if (content === null) return { ok: false, error: 'not_found' };
        return { ok: true, kind: 'file', file: { name, file, path: listed(repoPath), content } };
      }
      const skill: Skill = {
        ...found.summary,
        description: fm.description,
        version: fm.version,
        body: fm.body,
        allowedTools: fm.allowedTools,
        files: files.map(listed),
      };
      return { ok: true, kind: 'skill', skill };
    }
    return { ok: false, error: 'version_not_found', versions };
  }

  /**
   * The ONE read gate both surfaces resolve through, keyed by each skill's
   * `SKILL.md`. Shared so `listSkills` and `getSkill` can only ever give the
   * same verdict about the same skill — see the note at the `getSkill` call.
   *
   * Each skill is judged in the workspace it was READ from, at its path
   * there, so a branch's answer is judged by the
   * `access.md` tree that branch has — which is the point: a draft may be
   * where a skill's access rules are being changed, and judging it by the
   * default branch's rules would answer about a tree the caller is not
   * reading. For the same reason a skill of a space kept in another
   * repository is judged in that repository, never in the first.
   *
   * One batch per workspace. A repository other than the first that cannot be
   * asked denies its own skills and nobody else's.
   */
  private async readable(userEmail: string, skills: ParsedSkill[]): Promise<Set<ParsedSkill>> {
    const byWorkspace = new Map<string, ParsedSkill[]>();
    for (const skill of skills) byWorkspace.set(skill.home.wsId, [...(byWorkspace.get(skill.home.wsId) ?? []), skill]);
    const allowed = new Set<ParsedSkill>();
    // The released content of another repository: the part of a catalog that may be missing.
    const ofAnotherRepository = (wsId: string) => {
      const branch = branchForWorkspaceId(wsId);
      return repositoryKeyOfBranch(branch) !== PRIMARY_REPOSITORY_KEY && this.kb.isDefaultBranch(branch);
    };
    await Promise.all(
      [...byWorkspace].map(async ([wsId, mine]) => {
        const md = (s: ParsedSkill) => below(s.home.folder, 'SKILL.md');
        let verdicts: Map<string, boolean>;
        try {
          verdicts = await this.accessControl.canReadBatch(wsId, userEmail, mine.map(md));
        } catch (err) {
          // Any other workspace answers or the read fails, as it always has.
          if (!ofAnotherRepository(wsId)) throw err;
          log.warn(`the skills of ${wsId} could not be judged and are left out:`, { err });
          return;
        }
        // Fail closed: keep a skill only on an explicit `true` verdict — a missing
        // entry counts as denied, matching the KB's default-deny read model (and the
        // tool-manuals catalog). `!== false` would silently EXPOSE a skill any time
        // the checker skips a path.
        for (const s of mine) if (verdicts.get(md(s)) === true) allowed.add(s);
      }),
    );
    return allowed;
  }

  /**
   * The skills of `catalog` (or of `skills`, a slice of it) this caller may
   * read, by the gate above — one per name. A name is unique per owner, not
   * across owners: two people may each keep a personal skill called the same,
   * and each reads their own. The shared copy, first in catalog order, wins
   * over a reader's personal one, as it always has.
   */
  private async readableSkills(
    catalog: Catalog,
    userEmail: string,
    skills: ParsedSkill[] = catalog.skills,
  ): Promise<ParsedSkill[]> {
    const allowed = await this.readable(userEmail, skills);
    return dedupeById(skills.filter((s) => allowed.has(s)), (s) => s.summary.name);
  }

  /**
   * The catalog an answer comes out of, and the branch to MARK it with —
   * `branch` undefined when the answer is the released one, so every surface
   * that names no branch is answered exactly as it was before this input
   * existed.
   */
  private async catalogFor(branch?: string): Promise<{ catalog: Catalog; branch?: string }> {
    const named = branch?.trim();
    // A blank branch is a missing one, and the safe reading of a missing
    // branch is the released catalog: it serves only approved skills. A name
    // that is REAL but unknown is not reinterpreted that way — it is the 404
    // `readBranch` lets through. Naming the default branch is the same answer
    // as naming nothing, mark included: there is nothing unmerged about it.
    // That holds for the default branch of every repository.
    if (!named || this.kb.isDefaultBranch(named)) return { catalog: await this.defaultCatalog() };
    return { catalog: await this.readBranch(named), branch: named };
  }

  private async defaultCatalog(): Promise<Catalog> {
    const cached = this.cache.get();
    if (cached) return cached;
    // Token first: a merge's `invalidate()` can land while the scan is still
    // reading the pre-merge tree, and storing that read afterwards would undo
    // the drop for a full TTL.
    const token = this.cache.begin();
    const { catalog, complete } = await this.readDefault();
    // A space that could not be read is tried again by the next caller, not
    // left out for a whole TTL: a repository made a moment ago is opened on
    // this server shortly after its space is listed.
    if (complete) this.cache.set(catalog, token);
    return catalog;
  }

  /**
   * The released catalog: every Skills & Tools space, on the default branch
   * of its repository. A space that cannot be read is left out, because the
   * manual/tools must never break when skills can't be read. A NAMED branch
   * does not degrade: see `readBranch`.
   */
  private async readDefault(): Promise<{ catalog: Catalog; complete: boolean }> {
    const found: ParsedSkill[] = [];
    let complete = true;
    for (const space of this.places.skillsSpaces()) {
      try {
        found.push(...(await this.scanSpace(await this.open(space.branch), space)));
      } catch (err) {
        complete = false;
        log.warn(`the skills of the space "${space.space.name}" could not be read and are left out:`, { err });
      }
    }
    return { catalog: { skills: this.inCatalogOrder(found), digests: new Map() }, complete };
  }

  /**
   * One branch's clone, scanned. Deliberately NOT cached and deliberately NOT
   * degraded:
   *  - no cache, because the caller of a branch read is usually the agent that
   *    just wrote the skill, and a minute-old answer would hide its own work;
   *  - no degrading, because a branch nobody ever pushed must answer the 404
   *    the file tools answer (`BranchNotFoundError`, naming the branch) — an
   *    empty list would read as "that branch has no skills", which is a
   *    different and untrue statement.
   *
   * Resolving the workspace clones the branch on first use, so a call naming a
   * branch for the first time waits for a clone.
   *
   * A draft holds changes to ONE repository, so its catalog is that
   * repository's part: the Skills & Tools spaces kept in it.
   */
  private async readBranch(branch: string): Promise<Catalog> {
    const tree = await this.open(branch);
    const found: ParsedSkill[] = [];
    for (const space of this.places.skillsSpaces(repositoryKeyOfBranch(branch))) found.push(...(await this.scanSpace(tree, space)));
    return { skills: this.inCatalogOrder(found), digests: new Map() };
  }

  /**
   * One branch, opened to be scanned. With reads from the repository on, a
   * branch with no checkout is read there, with none made. This is how the
   * default branch of another repository is usually held.
   */
  private async open(branch: string): Promise<ScanTree> {
    if (this.readsFromStore) {
      const tree = await openTree(this.workspaceService, branch);
      const store = tree.store;
      const files: CatalogFiles = store
        ? {
            walker: store,
            read: (abs) => store.readBytes(abs),
            readPinned: async (abs) => {
              if (await store.linkAlong(abs)) throw new LinkNotRead();
              return (await store.readBytes(abs)).toString('utf-8');
            },
          }
        : this.diskFiles;
      return { wsId: tree.wsId, kbRoot: tree.repoDir, files };
    }
    const wsId = (await this.workspaceService.getOrCreateForBranch(branch)).id;
    const kbRoot = path.join(await this.workspaceService.getWorkspacePath(wsId), this.kbDirName);
    return { wsId, kbRoot, files: this.diskFiles };
  }

  /** A clone's files, read from the disk. */
  private get diskFiles(): CatalogFiles {
    return { walker: this.disk, read: (abs) => fs.readFile(abs) };
  }

  private readsFromStore = false;

  /**
   * From here on, the skills of a named branch with no checkout are read from
   * the repository (`WorkspaceService.readPlaceOf`, which must be on too), with
   * no checkout made. Off, naming a branch checks it out, as before.
   */
  readCheckoutlessFromStore(): void {
    this.readsFromStore = true;
  }

  /**
   * Does this skill, as the branch has it, differ from the `released` copy —
   * by the content of its FOLDER? It is absent from the released catalog (or
   * listed there at another path), or one of the files the two catalogs list
   * for it differs byte for byte.
   *
   * Reading both folders is the price of saying something true, and it is paid
   * only on a branch read: a skill folder is instructions plus a few assets.
   * A file that cannot be read on either side counts as a difference — unable
   * to prove the branch's copy is the released one, the honest answer is that
   * it is not approved.
   *
   * Both sides go through `digestOf`, so the RELEASED side is read once per
   * cached catalog rather than once per skill per call: a listing of N skills
   * used to re-hash all N released folders on every call, and each `getSkill`
   * re-hashed one of them again.
   */
  private async differs(released: Catalog, branchCatalog: Catalog, skill: ParsedSkill): Promise<boolean> {
    const mirror = released.skills.find(
      (s) => s.summary.name === skill.summary.name && s.summary.path === skill.summary.path,
    );
    if (!mirror) return true;
    const [onBranch, onDefault] = await Promise.all([
      this.digestOf(branchCatalog, skill),
      this.digestOf(released, mirror),
    ]);
    return onBranch === null || onDefault === null || onBranch !== onDefault;
  }

  /**
   * One skill folder's digest in one catalog's clone, computed at most once
   * for that catalog. The folder path is a unique key within a catalog — a
   * folder holds one `SKILL.md`, so it yields one skill — and the file list
   * the digest covers comes from that same catalog's scan.
   *
   * Memoizing means a released folder's ASSETS are now as stale as the rest
   * of the catalog that names them: both are refreshed by the TTL and dropped
   * together by `invalidate()` on a merge to the default branch. A branch
   * catalog is built per call and so is its memo, which is what a draft read
   * needs — the agent's own last write must show.
   */
  private digestOf(catalog: Catalog, skill: ParsedSkill): Promise<string | null> {
    const key = skill.summary.path;
    const memo = catalog.digests.get(key);
    if (memo) return memo;
    // The promise, not the value: skills asked for at once share one read.
    // A rejection is dropped rather than kept — `folderDigest` answers `null`
    // for a file it cannot read, so a throw here is a defect, and holding it
    // would answer with it for the catalog's whole life.
    const pending = folderDigest(skill);
    catalog.digests.set(key, pending);
    pending.catch(() => catalog.digests.delete(key));
    return pending;
  }

  /**
   * The skills of a space, in one tree of its repository. A space has no
   * fixed structure: its whole folder is walked, and a skill is any folder
   * with a `SKILL.md`.
   */
  private scanSpace(tree: ScanTree, space: SkillsSpace): Promise<ParsedSkill[]> {
    const { folder, name } = space.space;
    return this.scanRoot(tree, { folder, listed: space.outward(folder), space: name });
  }

  /**
   * The skills under one root of a tree. `folder` is the root from the
   * repository's root, `listed` the same folder as the catalogue names it.
   */
  private async scanRoot(
    tree: ScanTree,
    root: { folder: string; listed: string; space: string },
  ): Promise<ParsedSkill[]> {
    const { kbRoot, files } = tree;
    // Skills may be grouped in category subfolders (each carrying its own
    // access.md), so a SKILL.md can live at any depth under either root. Walk
    // the tree and treat every folder that directly contains a SKILL.md as a
    // skill; don't descend past it — its inner files are bundled assets, not
    // nested skills. The skill name is the leaf folder name; its path is the
    // full repo-relative folder (e.g. `Skills/Engineering/deploy`).
    //
    // `.bevelignore` files INSIDE a root are honoured on the way down, the
    // same layered rules the file tree applies: a repository that carries a
    // build output beside its source (a `dist/` holding compiled copies of
    // every skill) would otherwise list each skill twice and refuse the
    // duplicate — the wrong one, half the time. The REPO-ROOT file is
    // deliberately not consulted: it is where the template hides `Plugins/`
    // from the Knowledge tree, and a rule that hides a root from the browser
    // must not empty the catalog that root exists to feed.
    const out: ParsedSkill[] = [];
    const isSkillFolder = (entries: readonly { name: string; isFile(): boolean }[]) =>
      entries.some((e) => e.isFile() && e.name === 'SKILL.md');
    const disk = files.walker;
    await disk.walk(
      path.join(kbRoot, ...root.folder.split('/')),
      {
        skip: (e) => e.isDirectory() && e.name.startsWith('.'),
        ignore: true,
        // A skill folder is a LEAF whatever the ignore rules say of it — so
        // judged on what is THERE: a rule naming its SKILL.md suppresses the
        // skill (below), it does not turn the folder's assets into skills of
        // their own.
        leaf: (dir) => isSkillFolder(dir.listed),
      },
      [
        {
          async onDir(rel, entries, { abs: dir, listed, ignore }) {
            if (!isSkillFolder(listed)) return;
            if (!isSkillFolder(entries)) return; // the SKILL.md is ignored: no skill
            const relFolder = below(root.listed, rel);
            const folder = below(root.folder, rel);
            // A repository that is itself one skill has no folder to be named after: its space names it.
            const folderName = folder === '' ? root.space : path.basename(dir);
            let raw: string;
            try {
              raw = (await files.read(path.join(dir, 'SKILL.md'))).toString('utf-8');
            } catch (err) {
              // Gone since the listing, or reached through a link: no skill.
              // Any other failure is said, never taken for a missing skill.
              if (isAbsence(err) || err instanceof LinkNotRead) return;
              throw err;
            }
            const fm = parseSkillFrontmatter(raw);
            // Identity via the shared rule: frontmatter `id` → `name` → folder name.
            // `getSkill()` refuses unsafe names (path separators, `.`/`..`), so a
            // declared id that fails the same check would list but never fetch —
            // fall back to the folder name (a readdir entry, safe by construction)
            // to keep listing and lookup consistent.
            const declared = resolveDeclaredId(fm.frontmatter, folderName);
            const name = isSafeSkillName(declared) ? declared : folderName;
            out.push({
              summary: {
                name,
                description: fm.description,
                version: fm.version,
                path: relFolder,
              },
              body: fm.body,
              allowedTools: fm.allowedTools,
              files: await listBundledFiles(disk, dir, relFolder, ignore),
              home: { ...tree, folder, space: root.space },
            });
          },
        },
      ],
    );
    return out;
  }

  /** The skills of a catalog in the order its readers take them, one per id. */
  private inCatalogOrder(out: ParsedSkill[]): ParsedSkill[] {
    // A skill's id (frontmatter `id`/`name`, else folder name) is how getSkill()
    // resolves it, so it must be unique — per OWNER: a personal folder is one
    // person's, nobody else reads it, so a name there never takes a skill away
    // from another person, nor theirs from them (`readableSkills` picks one per
    // name for each reader). A shared skill still takes the name from every
    // personal one. Sort by (name, shared before personal, space, path) for a
    // deterministic winner, then REFUSE later duplicates via the shared dedup:
    // the same rule tools use (no silent auto-suffix that would rebind an id
    // under the caller).
    const ownerOf = (s: ParsedSkill) => personalPluginFolderOf(s.summary.path, this.kb.layout);
    out.sort(
      (a, b) =>
        a.summary.name.localeCompare(b.summary.name) ||
        Number(ownerOf(a) !== null) - Number(ownerOf(b) !== null) ||
        a.home.space.localeCompare(b.home.space) ||
        a.summary.path.localeCompare(b.summary.path),
    );
    const shared = new Set(out.filter((s) => ownerOf(s) === null).map((s) => s.summary.name));
    const idOf = (s: ParsedSkill) =>
      shared.has(s.summary.name) ? s.summary.name : `${ownerOf(s)}\u0000${s.summary.name}`;
    return dedupeById(out, idOf, (s) =>
      log.warn(
        `skipping "${s.summary.path}": id "${s.summary.name}" is already used by another skill — ` +
          'give it a unique `id`/`name` in its SKILL.md frontmatter.',
      ),
    );
  }
}

// --- helpers ------------------------------------------------------------------

/**
 * The one line a skill read from an unmerged branch begins with. Exported
 * because the tool surface documents it and the tests assert it: there is one
 * sentence, in one place, and an agent that has read it once recognises it.
 */
export function unmergedSkillNotice(branch: string): string {
  return `This skill is read from the unmerged branch "${gitBranchOf(branch)}" and is not approved.`;
}

/**
 * Say, on the answer itself, that it came off a branch that changed this skill.
 *
 * The body gets the line because the body is what an agent reads and acts on;
 * a bundled file gets the flags beside its content, never a sentence inside it
 * (prepending prose to a script is a syntax error, not a warning).
 */
function asUnmerged(result: Extract<GetSkillResult, { ok: true }>, branch: string): GetSkillResult {
  if (result.kind === 'file') {
    return { ...result, file: { ...result.file, unmerged: true, branch } };
  }
  return {
    ...result,
    skill: {
      ...result.skill,
      unmerged: true,
      branch,
      body: `${unmergedSkillNotice(branch)}\n\n${result.skill.body}`,
    },
  };
}

/**
 * A digest of a skill folder as its own catalog lists it: `SKILL.md` plus
 * every bundled file, each hashed under its relative name so a renamed,
 * added or dropped asset is a difference too — and so a file one branch's
 * ignore rules hide is one as well. `null` when a listed file cannot be read,
 * which the caller treats as "cannot prove it is the released copy".
 */
async function folderDigest(skill: ParsedSkill): Promise<string | null> {
  const { kbRoot, folder, files } = skill.home;
  if (!kbRoot) return null;
  const rels = ['SKILL.md', ...skill.files.map((f) => f.slice(skill.summary.path.length + 1))].sort();
  const hash = createHash('sha256');
  for (const rel of rels) {
    hash.update(`${rel}\0`);
    try {
      hash.update(await files.read(path.join(kbRoot, ...below(folder, rel).split('/'))));
    } catch {
      return null;
    }
  }
  return hash.digest('hex');
}

/**
 * Skill names are folder names; reject anything that could escape the folder.
 *
 * Exported because the pending-skill surface resolves a name from a SKILL.md
 * that is not on disk yet and must land on the SAME id the catalog will give it
 * once merged — a second copy of this rule would drift.
 */
export function isSafeSkillName(name: string): boolean {
  return name.length > 0 && !name.includes('/') && !name.includes('\\') && name !== '.' && name !== '..';
}

/** A bundled-file path must stay inside the skill folder. */
function isSafeRelFile(file: string): boolean {
  if (!file || file.includes('\\') || path.isAbsolute(file)) return false;
  return file.split('/').every((seg) => seg.length > 0 && seg !== '..');
}

function scalarToString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/** The mapping under `key`, or an empty one when there is none (or it is not a mapping). */
function nested(data: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = data[key];
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Exported for the pending-skill surface, which parses a SKILL.md read at a
 * change request's ref rather than off disk. Same parser deliberately: a
 * proposed skill must be described by the same rules that will describe it once
 * it is released, or the card in review and the card after approval disagree.
 */
export function parseSkillFrontmatter(raw: string): {
  description: string;
  version?: string;
  allowedTools?: string[];
  body: string;
  /** The parsed frontmatter object (for shared id resolution: `id`/`name`). */
  frontmatter: Record<string, unknown>;
} {
  const fm = extractFrontmatter(raw);
  if (!fm) return { description: '', body: raw.trimStart(), frontmatter: {} };

  const body = fm.body.trimStart();
  let data: Record<string, unknown> = {};
  try {
    // Resilient: `toJS` returns the best-effort value even if some entry is
    // malformed, so one bad field never drops the rest.
    const parsed = parseDocument(fm.frontmatter).toJS();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    /* keep empty metadata */
  }

  const description = typeof data.description === 'string' ? data.description.trim() : '';
  // `metadata.version` is where the Agent Skills format keeps a version and
  // what the platform writes; a top-level `version` and `lifecycle.version`
  // (other conventions a skill may arrive with) are read when it is absent.
  const version =
    scalarToString(nested(data, 'metadata').version) ??
    scalarToString(data.version) ??
    scalarToString(nested(data, 'lifecycle').version);

  // `allowed-tools` is a space-separated string (agentskills) or a YAML list.
  const at = data['allowed-tools'];
  const allowedTools = Array.isArray(at)
    ? at.map((t) => String(t))
    : typeof at === 'string'
      ? at.split(/\s+/).filter(Boolean)
      : undefined;

  return { description, version, allowedTools, body, frontmatter: data };
}

/**
 * Repo-root-relative paths of every bundled file under a skill folder
 * (excludes SKILL.md), under the same ignore rules the walk applied on the
 * way down — a rule in the skill's own `.bevelignore` or any folder above
 * hides an asset from the listing, and therefore (see `getSkill`) from
 * being served.
 */
async function listBundledFiles(disk: ITreeWalker, dir: string, relFolder: string, rules: IgnoreRules): Promise<string[]> {
  const rels: string[] = [];
  await disk.walkKb(
    dir,
    [
      {
        onFile(sub, name) {
          if (sub || name !== 'SKILL.md') rels.push(sub ? `${sub}/${name}` : name);
        },
      },
    ],
    // `rules` are those in force in the skill folder itself; the walk layers
    // its own file once more (a no-op) and any deeper one on the way down.
    { ignore: rules },
  );
  return rels.sort().map((rel) => `${relFolder}/${rel}`);
}
