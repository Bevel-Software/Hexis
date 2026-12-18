/**
 * A move or rename of content that has access rules, off the main branch.
 * The rules are attached to the place on the main branch. At a new path in
 * a draft the content would follow the rules of the folder above it, so the
 * move is refused there. On the main branch the rules stay with what moves.
 * The app's move route and the agent's `move_file` both ask here.
 */
import { VersionControlDomainError } from '../../shared/domain-errors.js';
import { branchForWorkspaceId } from '../../shared/workspace-id.js';
import type { KbContext } from '../../shared/kb-context.js';
import type { IAccessControl } from '../access/index.js';

/** The sentence a move of ruled content in a draft is refused with. */
export function ruledMoveRefusal(repoRelativePath: string): string {
  return (
    `"${repoRelativePath}" has access rules of its own, or holds something that has, ` +
    'so it cannot be moved or renamed in a draft; move it on the main branch.'
  );
}

/** A 409 of kind `ruled-move-in-draft`. */
export class RuledMoveInDraftError extends VersionControlDomainError {
  readonly kind = 'ruled-move-in-draft' as const;
  constructor(readonly path: string) {
    super(ruledMoveRefusal(path), 409, { kind: 'ruled-move-in-draft', path });
    this.name = 'RuledMoveInDraftError';
  }
}

/**
 * Why the file or folder at `repoRelativePath` may not be moved or renamed
 * in this workspace, or undefined when it may: the workspace is not the main
 * branch's, and rules stand on the path or on something below it.
 */
export async function ruledMoveInDraft(
  accessControl: Pick<IAccessControl, 'rulesUnder'>,
  kb: Pick<KbContext, 'isDefaultBranch'>,
  workspaceId: string,
  repoRelativePath: string,
): Promise<string | undefined> {
  if (kb.isDefaultBranch(branchForWorkspaceId(workspaceId))) return undefined;
  const slash = repoRelativePath.lastIndexOf('/');
  const parent = slash === -1 ? '' : repoRelativePath.slice(0, slash);
  // Asked at the folder above, which finds rules on the path itself, and at
  // the path, which finds those below it when the path is the top folder of
  // a space: the folder above that one is in no space and reports none.
  const [above, below] = await Promise.all([
    accessControl.rulesUnder(workspaceId, parent),
    accessControl.rulesUnder(workspaceId, repoRelativePath),
  ]);
  const ruled = [...above, ...below].some(
    (rules) => rules.governs === repoRelativePath || rules.governs.startsWith(`${repoRelativePath}/`),
  );
  return ruled ? ruledMoveRefusal(repoRelativePath) : undefined;
}
