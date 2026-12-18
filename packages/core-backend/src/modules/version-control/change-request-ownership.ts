import type { IAccessControl } from '../access/index.js';
import { EVERYONE_CANONICAL } from '../access-model/index.js';

/**
 * What the open of a change request says of its changed files' owners: the
 * service's answer, which the `open_change_request` tool and the open route
 * relay as they get it.
 */

/** How many paths an answer lists before it cuts; `all-paths` lifts the cut of the changed files. */
export const CHANGE_REQUEST_PATH_LIMIT = 25;

/**
 * Beside `notified`: the changed files that have no owner — no owner can be
 * told of those — or that the owners could not be resolved at all. Empty
 * when every file has an owner, or the request changes nothing.
 */
export interface ChangeRequestOwnership {
  /** The first {@link CHANGE_REQUEST_PATH_LIMIT} changed paths with no owner, in diff order. */
  unownedPaths?: string[];
  /** How many changed paths have no owner, cut or not. */
  unownedPathsTotal?: number;
  /** One sentence for the author: which files no owner was told of, and what to do. */
  ownersNote?: string;
}

/** What the access layer answers for the changed paths of a request, or null when it cannot. */
export type EligibleHoldersAtRef = Awaited<ReturnType<IAccessControl['eligibleWritersForPaths']>> | null;

/**
 * The open's word on the owners of the changed paths. A path with no owner is
 * one whose owner set names nobody and holds no `everyone` grant. Null
 * `touched` (the changed paths could not be listed) and null `owners` (the
 * access tree could not be resolved) say nothing about whether a file has an
 * owner, and are answered as that.
 */
export function ownershipOf(
  touched: string[] | null,
  owners: EligibleHoldersAtRef,
  targetBranch: string,
): ChangeRequestOwnership {
  if (touched?.length === 0) return {};
  if (!touched || !owners) {
    return {
      ownersNote:
        `The owners of the changed files could not be resolved on "${targetBranch}", so they were not notified. ` +
        "Share the request's link with a reviewer.",
    };
  }
  const unowned = touched.filter((p) => {
    const info = owners.get(p);
    return !info || (info.emails.size === 0 && !info.roles.includes(EVERYONE_CANONICAL));
  });
  if (unowned.length === 0) return {};
  const files = unowned.length === 1 ? '1 changed file because it has no owner' : `${unowned.length} changed files because they have no owner`;
  return {
    unownedPaths: unowned.slice(0, CHANGE_REQUEST_PATH_LIMIT),
    unownedPathsTotal: unowned.length,
    ownersNote:
      `No owner was notified about ${files} (\`unownedPaths\`). ` +
      "Name an owner in their folder's access.md, or share the request's link with a reviewer.",
  };
}
