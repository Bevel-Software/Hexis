import type { ChangeRequest, IVersionControlService } from '@bevel-software/platform-shared';
import type { WorkspaceService } from '../modules/workspace/workspace.service.js';
import type { KbContext } from './kb-context.js';
import { gitBranchOf, workspaceIdForBranch } from './workspace-id.js';
import type { IAccessControl } from '../modules/access/access-control.interface.js';
import { canonicalEmail, hashEmail } from './email-identity.js';
import { printable } from './printable.js';
import { logger } from './logging.js';

const log = logger('pending-proposals');

/**
 * The mechanics every "proposed, not released" surface shares.
 *
 * Skills and tools both have a half of their catalog that is NOT on the default
 * branch: a change request that ADDS a declaration has nothing on the default
 * branch to hang itself off, so until it merged the proposal was invisible to
 * its author and to the people who had to approve it. Both surfaces answer that
 * the same way — walk the OPEN change requests, keep the touched paths that
 * look like the declaration in question, decide who may see each one, and read
 * the file at the request's own branch — and only the "looks like" predicate and
 * the parsing differ.
 *
 * Kept in one place so the two cannot drift on the part that matters most: WHO
 * MAY SEE A PROPOSAL. It is narrower than who may see the catalog — the author,
 * and whoever could approve it. "Could approve it" is not re-stated as an
 * admin check; it is `canWrite` on the very path the request would create,
 * resolved on the DEFAULT branch. The new file carries no `access.md` of its
 * own, so that verdict inherits from the plugin folder, which IS the plugin's
 * admin; asking the access tree keeps these surfaces and the merge gate
 * answering with one voice. The branch's own copy of the tree is written by the
 * proposer and must not get a say in who reviews them.
 */
export interface ProposalSources {
  workspaceService: Pick<WorkspaceService, 'ensureRemotesFetched' | 'readFileAtRef'>;
  accessControl: Pick<IAccessControl, 'canWriteBatch'>;
  versionControl: Pick<IVersionControlService, 'listChangeRequests'>;
  /** Which branch of each repository is the released one. */
  kb: Pick<KbContext, 'isDefaultBranch'>;
  /**
   * The catalogue path (`<Space>/<path in it>`) of a path of the repository
   * `base` is a branch of, when it lies in a Skills & Tools space; null when
   * it does not. Absent (a harness with one repository and no spaces): the
   * path itself.
   */
  listedAs?: (base: string, repoRelPath: string) => string | null;
}

/** One file an open change request proposes, already read at that request's branch. */
export interface ProposedFile {
  /** The open change request that would release it. */
  cr: ChangeRequest;
  /** Repo-root-relative path of the proposed file: where it is read and judged. */
  path: string;
  /** The same file as the catalogue names it, its space first. */
  listed: string;
  /** The file's content at the request's branch. */
  content: string;
  /** True when the caller opened the request themselves. */
  isAuthor: boolean;
}

/**
 * Every file matching `matches` that an OPEN change request proposes and this
 * caller is entitled to see, with its branch content in hand.
 *
 * Never throws: these surfaces hang off the library's list load, and a review
 * shelf that cannot answer must not take the shelf down with it. Everything
 * degrades to "nothing pending".
 *
 * `matches` is where a surface states what it is looking for — and, because it
 * runs BEFORE the access batch, also where it drops what it already serves from
 * the default branch, so the batch stays as small as the answer.
 *
 * Order follows the change requests as the version-control service listed them; a
 * caller that wants a stable reading order sorts the result itself.
 */
export async function visibleProposedFiles(
  sources: ProposalSources,
  userEmail: string,
  /** Asked of a file's catalogue path. */
  matches: (listedPath: string) => boolean,
): Promise<ProposedFile[]> {
  const email = canonicalEmail(userEmail);
  if (!email) return [];

  let crs: ChangeRequest[];
  try {
    // Open, and aimed at the DEFAULT BRANCH of its repository. Everything
    // downstream is written in terms of that branch — the released set that
    // decides "added", and the access tree that decides who may review — so a
    // request targeting some other branch is not a proposal these surfaces can
    // speak about: merging it puts nothing in the catalog, and the card would
    // never resolve.
    crs = (await sources.versionControl.listChangeRequests()).filter(
      (c) => c.state === 'open' && sources.kb.isDefaultBranch(c.base),
    );
  } catch {
    return [];
  }
  if (crs.length === 0) return [];

  // A proposal is a file in a Skills & Tools space, of whichever repository
  // the request is in. Anything else a request touches is no skill or tool.
  const candidates = crs.flatMap((cr) =>
    cr.touchedNodePaths.flatMap((path) => {
      const listed = sources.listedAs ? sources.listedAs(cr.base, path) : path;
      return listed !== null && matches(listed) ? [{ cr, path, listed }] : [];
    }),
  );
  if (candidates.length === 0) return [];

  const authorHash = hashEmail(email);
  // One access load per target, resolved on that DEFAULT branch — see the
  // note on {@link ProposalSources} — and one refresh of its clone: the
  // branch copies are read through it at `origin/<branch>`, so a proposal
  // never needs a clone of its own. Best-effort: a failed fetch degrades to
  // "read what we have".
  const writableIn = new Map<string, Map<string, boolean>>();
  for (const base of new Set(candidates.map((c) => c.cr.base))) {
    const wsId = workspaceIdForBranch(base);
    const paths = candidates.filter((c) => c.cr.base === base).map((c) => c.path);
    writableIn.set(base, await sources.accessControl.canWriteBatch(wsId, email, paths).catch(() => new Map<string, boolean>()));
    await sources.workspaceService.ensureRemotesFetched(wsId).catch(() => undefined);
  }

  const out: ProposedFile[] = [];
  for (const { cr, path, listed } of candidates) {
    const isAuthor = !!cr.authorId && cr.authorId === authorHash;
    // Fail closed, matching the catalog: only an explicit `true` admits a
    // reviewer. A missing entry (the batch skipped the path, the tree could not
    // be read) means denied, never shown.
    if (!isAuthor && writableIn.get(cr.base)?.get(path) !== true) continue;

    const content = await readAt(sources.workspaceService, workspaceIdForBranch(cr.base), cr.branch, path);
    // Nothing to describe: the request touched the path but the file is gone at
    // its head (proposed then withdrawn within the branch), or unreadable.
    if (content === null) continue;
    out.push({ cr, path, listed, content, isAuthor });
  }
  return out;
}

/**
 * The file at a branch, or null when it is not there.
 *
 * `readFileAtRef` ALREADY answers `null` for genuine absence (a `git show` that
 * finds no such blob), so everything reaching the catch below is an infra
 * failure instead — an unresolvable workspace, a rejected ref, a git call that
 * timed out. The contract of this module is "never throws", so those still
 * become `null` and the card still drops; what they must not do is drop
 * SILENTLY, which is how a fetch problem reads as "the proposer withdrew it".
 * The warning is the difference between a shelf that degraded and a shelf that
 * lied.
 */
export async function readAt(
  workspaceService: Pick<WorkspaceService, 'readFileAtRef'>,
  wsId: string,
  branch: string,
  repoRelPath: string,
): Promise<string | null> {
  try {
    // Git's own name for the branch: a reference of another repository carries a `~` git cannot read.
    return await workspaceService.readFileAtRef(wsId, `origin/${gitBranchOf(branch)}`, repoRelPath);
  } catch (err) {
    // Every interpolated value is attacker-shaped: the path and the branch come
    // off a change request somebody else opened, and the reason comes off git.
    // A raw newline or an escape sequence in any of them forges a log line or
    // steers the operator's terminal, so all three go through `printable`.
    log.warn(
      `could not read ${printable(repoRelPath)} at origin/${printable(branch)} in ${printable(wsId)}; ` +
        `dropping it from the review shelf: ${printable(err instanceof Error ? err.message : String(err))}`,
    );
    return null;
  }
}
