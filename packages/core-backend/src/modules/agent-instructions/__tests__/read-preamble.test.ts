import { primaryBranch } from '../../../__tests__/branch-refs.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BRANCH as DEFAULT_GIT_BRANCH } from '@bevel-software/platform-shared';
const DEFAULT_BRANCH = primaryBranch(DEFAULT_GIT_BRANCH);
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import { readFormerDescriptionFile, type PreambleWorkspace } from '../read-preamble.js';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { testKbContext } from '../../../__tests__/kb-context.js';

/** The one disk, as production wires it. */
const disk = new NodeFs();

/**
 * The reader against a real directory: a regular file is read, an absent one
 * is `null`, and anything that is not a regular file (a symlink above all,
 * since this file is read as the platform and broadcast to every agent) is
 * refused with an error rather than followed or reported as absent.
 */

const KB = 'knowledge-base';
let root: string;
let wsDir: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-preamble-'));
  wsDir = path.join(root, workspaceIdForBranch(DEFAULT_BRANCH));
  await fs.mkdir(path.join(wsDir, KB), { recursive: true });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function workspace(): PreambleWorkspace & { getOrCreateForBranch: ReturnType<typeof vi.fn>; getWorkspacePath: ReturnType<typeof vi.fn> } {
  return {
    getOrCreateForBranch: vi.fn(async () => ({ id: workspaceIdForBranch(DEFAULT_BRANCH) })) as never,
    getWorkspacePath: vi.fn(async () => wsDir) as never,
  };
}

describe('readFormerDescriptionFile', () => {
  it('reads the default branch copy at <kbDirName>/mcp-description.md, creating the workspace first', async () => {
    await fs.writeFile(path.join(wsDir, KB, 'mcp-description.md'), 'Acme.\n', 'utf8');
    const ws = workspace();
    expect(await readFormerDescriptionFile(ws, testKbContext({ kbDirName: KB }), disk)).toBe('Acme.\n');
    expect(ws.getOrCreateForBranch).toHaveBeenCalledWith(DEFAULT_BRANCH);
    expect(ws.getWorkspacePath).toHaveBeenCalledWith(workspaceIdForBranch(DEFAULT_BRANCH));
  });

  it("spells the path with the deployment's own KB dir name", async () => {
    await fs.mkdir(path.join(wsDir, 'kb'), { recursive: true });
    await fs.writeFile(path.join(wsDir, 'kb', 'mcp-description.md'), 'Renamed root.', 'utf8');
    expect(await readFormerDescriptionFile(workspace(), testKbContext({ kbDirName: 'kb' }), disk)).toBe('Renamed root.');
    expect(await readFormerDescriptionFile(workspace(), testKbContext({ kbDirName: KB }), disk)).toBeNull(); // the default-named root has none
  });

  it('a file that is not there is an absence, not a fault', async () => {
    expect(await readFormerDescriptionFile(workspace(), testKbContext({ kbDirName: KB }), disk)).toBeNull();
  });

  it('refuses a symlink: the secret it points at is never read, and it is not an absence either', async () => {
    const secret = path.join(root, 'secret.txt');
    await fs.writeFile(secret, 'DATABASE_URL=postgres://…', 'utf8');
    await fs.symlink(secret, path.join(wsDir, KB, 'mcp-description.md'));
    await expect(readFormerDescriptionFile(workspace(), testKbContext({ kbDirName: KB }), disk)).rejects.toThrow(/symlink, not a regular file/);
  });

  it('refuses a repository folder reached through a link — the whole path must be its own, not only the file', async () => {
    // The file is a regular file; the folder above it is a link elsewhere.
    const elsewhere = path.join(root, 'elsewhere');
    await fs.mkdir(elsewhere, { recursive: true });
    await fs.writeFile(path.join(elsewhere, 'mcp-description.md'), 'Not the repository.', 'utf8');
    await fs.rm(path.join(wsDir, KB), { recursive: true });
    await fs.symlink(elsewhere, path.join(wsDir, KB), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(readFormerDescriptionFile(workspace(), testKbContext({ kbDirName: KB }), disk)).rejects.toThrow(/through a symlink/);
  });

  it('reads through a link ABOVE the workspace — a mounted volume is the operator\'s, not the repository\'s', async () => {
    await fs.writeFile(path.join(wsDir, KB, 'mcp-description.md'), 'Acme.\n', 'utf8');
    const mount = path.join(root, 'mount');
    await fs.symlink(wsDir, mount, process.platform === 'win32' ? 'junction' : 'dir');
    const ws = workspace();
    ws.getWorkspacePath.mockImplementation(async () => mount);
    expect(await readFormerDescriptionFile(ws, testKbContext({ kbDirName: KB }), disk)).toBe('Acme.\n');
  });

  it('refuses a directory squatting the name', async () => {
    await fs.mkdir(path.join(wsDir, KB, 'mcp-description.md'));
    await expect(readFormerDescriptionFile(workspace(), testKbContext({ kbDirName: KB }), disk)).rejects.toThrow(/directory, not a regular file/);
  });

  it('a KB directory that is a regular file is an ABSENT preamble, the shared rule for "nothing can be there"', async () => {
    // The lstat below it fails with ENOTDIR. Nothing can live under a regular
    // file, so this is absence — the same answer every other reader in the
    // platform gives it (see `isAbsence`), not a fault to broadcast. A root
    // squatted this way is the startup phase's to refuse, loudly, once.
    await fs.rm(path.join(wsDir, KB), { recursive: true });
    await fs.writeFile(path.join(wsDir, KB), 'not a directory', 'utf8');
    expect(await readFormerDescriptionFile(workspace(), testKbContext({ kbDirName: KB }), disk)).toBeNull();
  });

  it('an lstat that fails for any reason but absence throws, never an empty preamble', async () => {
    // A disk fault (EACCES here) must never masquerade as "no preamble": the
    // admin wrote one, and answering null would silently drop it from every
    // agent session. Spied rather than staged, so the property holds on
    // every platform.
    const real = fs.lstat;
    const spy = vi.spyOn(fs, 'lstat').mockImplementation(((p: string) =>
      String(p).endsWith('mcp-description.md')
        ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
        : (real as (p: string) => Promise<unknown>).call(fs, p)) as never);
    try {
      await expect(readFormerDescriptionFile(workspace(), testKbContext({ kbDirName: KB }), disk)).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      spy.mockRestore();
    }
  });

  // Root reads a mode-000 file, and Windows has no mode bits to deny with, so neither can make the open fail.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('an open that fails for any reason but absence throws too', async () => {
    const file = path.join(wsDir, KB, 'mcp-description.md');
    await fs.writeFile(file, 'Acme.', 'utf8');
    await fs.chmod(file, 0o000); // the lstat still passes; the open is what fails
    await expect(readFormerDescriptionFile(workspace(), testKbContext({ kbDirName: KB }), disk)).rejects.toMatchObject({ code: 'EACCES' });
  });

  it('a workspace that cannot be located throws too', async () => {
    const eio = Object.assign(new Error('disk'), { code: 'EIO' });
    const ws = workspace();
    ws.getWorkspacePath.mockImplementation(async () => {
      throw eio;
    });
    await expect(readFormerDescriptionFile(ws, testKbContext({ kbDirName: KB }), disk)).rejects.toBe(eio);
  });
});
