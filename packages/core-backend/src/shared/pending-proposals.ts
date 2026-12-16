import type { ChangeRequest, IVersionControlService } from '@bevel-software/platform-shared';
import type { WorkspaceService } from '../modules/workspace/workspace.service.js';
import type { KbContext } from './kb-context.js';
import type { IAccessControl } from '../modules/access/access-control.interface.js';
import { canonicalEmail, hashEmail } from './email-identity.js';
import { mapPooled } from './map-pooled.js';
import { printable } from './printable.js';
import { logger } from './logging.js';

const log = logger('pending-proposals');

/** Git reads on proposal branches allowed in flight at once. */
const READS_AT_ONCE = 4;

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
  /** Which branch is the released one, and its clone. */
  kb: Pick<KbContext, 'defaultBranch' | 'defaultWorkspaceId'>;
}

/** One file an open change request proposes, already read at that request's branch. */
export interface ProposedFile {
  /** The open change request that would release it. */
  cr: ChangeRequest;
  /** Repo-root-relative path of the proposed file. */
  path: string;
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
  matches: (repoRelPath: string) => boolean,
): Promise<ProposedFile[]> {
  const email = canonicalEmail(userEmail);
  if (!email) return [];

  let crs: ChangeRequest[];
  try {
    // Open, and aimed at the DEFAULT BRANCH. Everything downstream is written
    // in terms of that branch — the released set that decides "added", and the
    // access tree that decides who may review — so a request targeting some
    // other branch is not a proposal these surfaces can speak about: merging it
    // puts nothing in the catalog, and the card would never resolve.
    const defaultBranch = sources.kb.defaultBranch;
    crs = (await sources.versionControl.listChangeRequests()).filter(
      (c) => c.state === 'open' && c.base === defaultBranch,
    );
  } catch {
    return [];
  }
  if (crs.length === 0) return [];

  const candidates = crs.flatMap((cr) =>
    cr.touchedNodePaths.filter(matches).map((path) => ({ cr, path })),
  );
  if (candidates.length === 0) return [];

  const wsId = sources.kb.defaultWorkspaceId();
  const authorHash = hashEmail(email);

  // One access load for every candidate, resolved on the DEFAULT branch — see
  // the note on {@link ProposalSources}.
  const writable = await sources.accessControl
    .canWriteBatch(
      wsId,
      email,
      candidates.map((c) => c.path),
    )
    .catch(() => new Map<string, boolean>());

  // The branch copies are read through the default branch's clone at
  // `origin/<branch>`, so a proposal never needs a clone of its own. Refresh
  // first, best-effort: a request pushed seconds ago is worth one fetch, and a
  // failed fetch should degrade to "read what we have".
  await sources.workspaceService.ensureRemotesFetched(wsId).catch(() => undefined);

  const out: ProposedFile[] = [];
  // A few reads at a time, not one per candidate at once: each read waits on
  // git, and a shelf of 30 proposals must not hold 30 git calls open together.
  // mapPooled keeps READS_AT_ONCE in flight and refills a slot as soon as a
  // read finishes, so one slow read cannot idle the other slots, and answers
  // in candidate order even when reads finish in another order.
  const files = await mapPooled(
    candidates,
    READS_AT_ONCE,
    async ({ cr, path }): Promise<ProposedFile | null> => {
      const isAuthor = !!cr.authorId && cr.authorId === authorHash;
      // Fail closed, matching the catalog: only an explicit `true` admits a
      // reviewer. A missing entry (the batch skipped the path, the tree could
      // not be read) means denied, never shown.
      if (!isAuthor && writable.get(path) !== true) return null;

      const content = await readAt(sources.workspaceService, wsId, cr.branch, path);
      // Nothing to describe: the request touched the path but the file is gone
      // at its head (proposed then withdrawn within the branch), or unreadable.
      return content === null ? null : { cr, path, content, isAuthor };
    },
  );
  for (const file of files) {
    if (file !== null) out.push(file);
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
    return await workspaceService.readFileAtRef(wsId, `origin/${branch}`, repoRelPath);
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
