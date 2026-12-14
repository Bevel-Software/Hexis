import fs from 'node:fs/promises';
import path from 'node:path';
import type { KbContext } from '../../shared/kb-context.js';
import { isAbsence, type IFsProbe } from '../../shared/fs.contract.js';
import { gitBranchOf } from '../../shared/workspace-id.js';
import type { WorkspaceService } from '../workspace/index.js';
import { PREAMBLE_FILE } from './compose.js';

/** The one reader both the hosted proxy and the agent-facing route call. */
export type AgentPreambleReader = () => Promise<string | null>;

/** The two workspace operations the reader needs, so a test can stand in for the service. */
export type PreambleWorkspace = Pick<WorkspaceService, 'getOrCreateForBranch' | 'getWorkspacePath'>;

/**
 * The raw content of `mcp-description.md` on the default branch, read with
 * PLATFORM privileges: the root is default-deny for reads, and the preamble is
 * a broadcast the admin writes for every connected agent, so it is never read
 * as the caller. `null` only for an ABSENT file (the disk's own definition of
 * absence); any other failure throws, so a disk fault never masquerades as
 * "no preamble". The workspace is
 * created first when it does not exist yet, exactly as the plugin archive
 * route does.
 *
 * SYMLINKS ARE REFUSED, the same rule the plugin archive applies. This file is
 * read as the platform and sent to every agent, so a link at this name (they
 * only arrive by direct git push; the platform's own write paths never create
 * one) would broadcast whatever the server process can read. `lstat` rejects a
 * link or any non-regular entry before the open, and the open itself uses
 * `O_NOFOLLOW` and reads through the handle it checked, so the bytes sent come
 * from the inode the check passed rather than from a path swapped in between.
 * The rule covers the WHOLE path below the workspace, not only the final
 * component: the repository folder resolved through a link would put a
 * regular file at the name with the link a level up, so the path's realpath
 * must equal the spelled path under the workspace's own — identity, as the
 * archive demands it, not mere containment. (The workspace root may itself
 * sit behind a link — a mounted volume — which is the operator's, not the
 * repository's, and is allowed.)
 *
 * Inside the workspace the repository is the `<kbDirName>/` folder, so the
 * path is `<kbDirName>/mcp-description.md`, the same shape `SkillService` and
 * the archive route use.
 */
export async function readAgentPreamble(
  workspace: PreambleWorkspace,
  kb: Pick<KbContext, 'kbDirName' | 'defaultBranch' | 'defaultWorkspaceId'>,
  disk: IFsProbe,
): Promise<string | null> {
  const { kbDirName, defaultBranch } = kb;
  const notRegular = (kind: string): Error =>
    new Error(
      `${PREAMBLE_FILE} on branch "${gitBranchOf(defaultBranch)}" is a ${kind}, not a regular file at its own place; ` +
        'refusing to read it. Replace it with a plain markdown file in the repository folder.',
    );
  await workspace.getOrCreateForBranch(defaultBranch);
  const wsDir = await workspace.getWorkspacePath(kb.defaultWorkspaceId());
  const abs = path.join(wsDir, kbDirName, PREAMBLE_FILE);

  const found = await disk.lstatOrNull(abs);
  if (found === null) return null;
  if (!found.isFile()) throw notRegular(found.isSymbolicLink() ? 'symlink' : found.isDirectory() ? 'directory' : 'special file');

  const [realWorkspace, realFile] = await Promise.all([
    fs.realpath(wsDir),
    fs.realpath(abs).catch((err: unknown) => {
      if (isAbsence(err)) return null; // deleted since the lstat: an absence, not a failure
      throw err;
    }),
  ]);
  if (realFile === null) return null;
  if (realFile !== path.join(realWorkspace, kbDirName, PREAMBLE_FILE)) throw notRegular('path through a symlink');

  const handle = await fs
    .open(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    .catch((err: NodeJS.ErrnoException) => {
      if (isAbsence(err)) return null; // deleted since the lstat: an absence, not a failure
      if (err.code === 'ELOOP') throw notRegular('symlink'); // O_NOFOLLOW's spelling of "the final component is a link"
      throw err;
    });
  if (handle === null) return null;
  try {
    if (!(await handle.stat()).isFile()) throw notRegular('special file');
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}
