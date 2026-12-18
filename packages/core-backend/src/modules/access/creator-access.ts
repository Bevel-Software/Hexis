/**
 * The read rule of someone who starts a new folder at the top of a space
 * they cannot read (see `ICreatorAccess`).
 */
import { logger } from '../../shared/logging.js';
import { printable } from '../../shared/printable.js';
import { repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';
import type { IAccessRules } from '../access-index/index.js';
import { creatorPrincipal, toKbRelative, validatePrincipal, type Creator, type ICreatorAccess } from '../access-model/index.js';
import { spaceHolding, type SpaceView } from '../spaces/index.js';
import type { IAccessControl } from './access-control.interface.js';

const log = logger('creator-access');

/** A path of a repository as the space that holds it sees it; null when no space does. */
export function inSpace(spaces: readonly SpaceView[], repositoryKey: string, repoRel: string): { space: SpaceView; path: string } | null {
  const space = spaceHolding(spaces, repositoryKey, repoRel);
  if (!space) return null;
  const path = space.folder === '' ? repoRel : repoRel === space.folder ? '' : repoRel.slice(space.folder.length + 1);
  return { space, path };
}

/**
 * The folder at the top of a space that a create at `pathInSpace` would
 * start, or null when it starts none: a create of the top itself, or of a
 * file directly in it.
 */
export function topFolderOf(pathInSpace: string, kind: 'file' | 'dir'): string | null {
  const segments = pathInSpace.split('/').filter(Boolean);
  if (segments.length < (kind === 'dir' ? 1 : 2)) return null;
  return segments[0]!;
}

export class CreatorAccessService implements ICreatorAccess {
  constructor(
    private readonly rules: Pick<IAccessRules, 'write' | 'nodeAt'>,
    private readonly accessControl: Pick<IAccessControl, 'canRead' | 'rulesChanged'>,
    private readonly spaces: () => readonly SpaceView[],
    private readonly kbDirName: string,
    /** Whether something is at a path of the workspace's repository, its saves included. */
    private readonly exists: (workspaceId: string, repoRel: string) => Promise<boolean>,
  ) {}

  async grantForCreate(workspaceId: string, creator: Creator, wsRelPath: string, kind: 'file' | 'dir'): Promise<void> {
    const rel = toKbRelative(wsRelPath, this.kbDirName);
    if (rel === null) return;
    const at = inSpace(this.spaces(), repositoryKeyOfWorkspaceId(workspaceId), rel);
    if (!at) return;
    const top = topFolderOf(at.path, kind);
    if (top === null) return;
    const topRepoRel = at.space.folder === '' ? top : `${at.space.folder}/${top}`;
    try {
      // Not new: on the main branch, or in this workspace.
      if ((await this.rules.nodeAt({ spaceId: at.space.id, path: top })) !== null) return;
      if (await this.exists(workspaceId, topRepoRel)) return;
      if (await this.accessControl.canRead(workspaceId, creator.email, topRepoRel)) return;
    } catch (err) {
      // What is there could not be told. The read gate asks the same and refuses the create.
      log.warn(`skipped the creator's read rule for ${printable(rel)}:`, { err });
      return;
    }
    const principal = validatePrincipal(creatorPrincipal(creator));
    if (principal.kind !== 'user') return;
    const { nodeIds } = await this.rules.write({ userId: creator.id ?? null }, async (writer) => {
      await writer.reserveFolder(at.space.id, top);
      await writer.edit({
        target: { spaceId: at.space.id, path: top },
        principal: { kind: 'person', email: principal.email, displayName: principal.displayName },
        next: (now) => (now.some((word) => word.verb === 'read' && !word.deny) ? now : [...now, { verb: 'read', deny: false }]),
        action: 'create',
        verb: 'read',
      });
    });
    if (nodeIds.length > 0) this.accessControl.rulesChanged(nodeIds);
  }
}
