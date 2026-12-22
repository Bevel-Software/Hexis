import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import type { WorkspaceService } from '../../workspace/workspace.service.js';
import { AccessControlService } from '../access-control.service.js';

const execFileAsync = promisify(execFile);
const PROCESS_MAP_DIR = 'knowledge-base';

/**
 * `git ls-tree` C-quotes a path with a non-ASCII character in its default
 * output, as "\303\204rzte/access.md". Read under that spelling the path
 * names nothing, so the folder's access.md would be missed and its read
 * rule lost. The at-ref listing reads `-z` output instead; this pins that
 * an access.md under such a folder decides who may read what sits in it,
 * for a file asked about at a commit.
 */
describe('AccessControlService: at-ref read gate under a folder git would quote', () => {
  let root: string;
  let repo: string;
  let commit: string;
  let svc: AccessControlService;
  const workspaceId = 'ws-atref-non-ascii';
  const FOLDER = 'Ärzte';
  const DOC = `${FOLDER}/Befund.md`;
  const READER_EMAIL = 'leser@example.com';
  const OUTSIDER_EMAIL = 'mia@example.com';

  async function git(...args: string[]): Promise<void> {
    await execFileAsync('git', ['-C', repo, ...args]);
  }

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-atref-non-ascii-'));
    const workspaceDir = path.join(root, workspaceId);
    repo = path.join(workspaceDir, PROCESS_MAP_DIR);
    await fs.mkdir(path.join(repo, FOLDER), { recursive: true });

    await fs.writeFile(path.join(repo, 'roles.yaml'), 'roles:\n  Admin:\n    - admin@example.com\n');
    await fs.writeFile(path.join(repo, 'access.md'), '---\nwrite:\n  - Admin\n---\n');
    // Read is default-deny; the folder grants it to one named reader.
    await fs.writeFile(path.join(repo, FOLDER, 'access.md'), '---\nread:\n  - Leser <leser@example.com>\n---\n');
    await fs.writeFile(path.join(repo, DOC), '# befund\n');

    await execFileAsync('git', ['init', '-b', 'main', repo]);
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('add', '-A');
    await git('commit', '-m', 'seed');
    commit = (await execFileAsync('git', ['-C', repo, 'rev-parse', 'HEAD'])).stdout.trim();

    const stub = {
      getWorkspacePath: async () => workspaceDir,
      // Fixture repo has no remote; at-ref model loading fetches best-effort.
      ensureRemotesFetched: async () => undefined,
    } as unknown as WorkspaceService;
    svc = new AccessControlService(stub, PROCESS_MAP_DIR, new NodeFs());
  });

  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('the named reader may read a file under the folder, an outsider may not', async () => {
    expect(await svc.canReadAtRef(workspaceId, commit, READER_EMAIL, DOC)).toBe(true);
    expect(await svc.canReadAtRef(workspaceId, commit, OUTSIDER_EMAIL, DOC)).toBe(false);
  });
});
