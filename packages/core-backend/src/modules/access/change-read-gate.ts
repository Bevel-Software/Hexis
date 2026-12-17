/**
 * The read-before-change gate: nothing is created, changed or removed where
 * its author cannot read. See `access-model/change-gate.ts` for the rule and
 * its one exception.
 */
import path from 'node:path';
import type { IFsProbe } from '../../shared/fs.contract.js';
import { repositoryKeyOfWorkspaceId } from '../../shared/workspace-id.js';
import type { WorkspaceService } from '../workspace/index.js';
import type { IAccessControl } from './access-control.interface.js';
import { AccessDeniedError, toKbRelative } from '../access-model/index.js';
import type { ChangeReadVerdict, ChangeTargetKind, IChangeReadGate } from '../access-model/index.js';
import type { SpaceView } from '../spaces/index.js';
import { inSpace, topFolderOf } from './creator-access.js';

export class ChangeReadGate implements IChangeReadGate {
  constructor(
    private readonly workspaceService: Pick<WorkspaceService, 'getWorkspacePath'> & Partial<Pick<WorkspaceService, 'readPlaceOf' | 'defaultBranchFiles'>>,
    private readonly accessControl: Pick<IAccessControl, 'canRead'>,
    private readonly kbDirName: string,
    private readonly disk: IFsProbe,
    private readonly spaces: () => readonly SpaceView[],
  ) {}

  async judge(workspaceId: string, userEmail: string, wsPath: string, kind: ChangeTargetKind): Promise<ChangeReadVerdict> {
    // A folder target may be the repository's own folder, which
    // `toKbRelative` reads as outside. As a folder it is the top, `''`.
    const norm = wsPath.replace(/^\.?\/+/, '').replace(/\/+$/, '');
    const rel = kind === 'dir' && norm === this.kbDirName ? '' : toKbRelative(wsPath, this.kbDirName);
    if (rel === null) return { allowed: true, via: 'outside-kb' };

    // A new folder at the top of a space: its creator gets a read rule on it
    // (`ICreatorAccess`), so what they create there stays visible to them.
    const at = inSpace(this.spaces(), repositoryKeyOfWorkspaceId(workspaceId), rel);
    const top = at ? topFolderOf(at.path, kind) : null;
    if (at && top !== null) {
      const topRepoRel = at.space.folder === '' ? top : `${at.space.folder}/${top}`;
      if (!(await this.exists(workspaceId, topRepoRel))) return { allowed: true, via: 'new-top-level-folder' };
    }
    if (await this.accessControl.canRead(workspaceId, userEmail, rel)) {
      return { allowed: true, via: 'readable' };
    }
    // The refusal names the path being changed, whether or not something is
    // at it. Naming the file when it is there and its folder when it is not
    // would tell the caller whether a file they may not read exists.
    return { allowed: false, unreadable: rel };
  }

  async assertMayChange(workspaceId: string, userEmail: string, wsPath: string, kind: ChangeTargetKind): Promise<void> {
    const verdict = await this.judge(workspaceId, userEmail, wsPath, kind);
    if (verdict.allowed) return;
    throw new AccessDeniedError({
      path: wsPath,
      eligibleRoles: [],
      eligibleUsers: [],
      unreadable: verdict.unreadable,
    });
  }

  /**
   * Whether something is at a path of this workspace: for a draft, in its
   * files; for a default branch, in the nodes of its spaces, over its
   * checkout's disk. Links are not followed: a link, dangling or not, is
   * something there.
   */
  private async exists(workspaceId: string, rel: string): Promise<boolean> {
    if (this.workspaceService.readPlaceOf) {
      const place = await this.workspaceService.readPlaceOf(workspaceId);
      const files = place.store?.files ?? this.workspaceService.defaultBranchFiles?.(workspaceId, place.repoDir) ?? this.disk;
      return (await files.lstatOrNull(path.join(place.repoDir, rel))) !== null;
    }
    const wsDir = await this.workspaceService.getWorkspacePath(workspaceId);
    return (await this.disk.lstatOrNull(path.join(wsDir, this.kbDirName, rel))) !== null;
  }
}
