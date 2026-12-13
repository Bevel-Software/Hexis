import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NodeFs } from '../../kb-fs/node-fs.js';

import type { WorkspaceService } from '../../workspace/workspace.service.js';
import { AccessControlService } from '../access-control.service.js';
import { branchRefFor, workspaceIdForBranch } from '../../../shared/workspace-id.js';

/**
 * A branch of a repository other than the first.
 *
 * Who holds which role and who is in which group is one answer for the whole
 * deployment: the first repository's default branch says it. The other
 * repository says, with its own `access.md` files, what those roles and
 * groups may do in it. Files named `roles.yaml` or `groups.yaml` in the other
 * repository are ordinary files there.
 */

const KB = 'knowledge-base';
const ADMIN = 'razvan@bevel.software';
const ENGINEER = 'ali@bevel.software';
const WRITER = 'writer@bevel.software';
const INTRUDER = 'intruder@bevel.software';

const HOME = workspaceIdForBranch('main');
const DOCS = workspaceIdForBranch(branchRefFor('docs', 'main'));

async function write(repo: string, rel: string, contents: string): Promise<void> {
  const abs = path.join(repo, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, contents);
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf-8',
  }).trim();

describe('access in a branch of another repository', () => {
  let root: string;
  let home: string;
  let docs: string;
  let ws: WorkspaceService;
  const service = () => new AccessControlService(ws, KB, new NodeFs());

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-access-other-repository-'));
    home = path.join(root, 'home', KB);
    docs = path.join(root, 'docs', KB);
    await write(home, 'roles.yaml', `roles:\n  Admin:\n    - ${ADMIN}\n  Engineer:\n    - ${ENGINEER}\n`);
    await write(home, 'groups.yaml', `groups:\n  Writers:\n    - ${WRITER}\n`);
    await write(home, 'access.md', '---\n---\nread:\n  - everyone\nwrite:\n  - Admin\n');
    await write(docs, 'access.md', '---\n---\nread:\n  - Engineer\nwrite:\n  - group/Writers\n');
    await write(docs, 'Guide.md', '# Guide\n');
    ws = {
      getWorkspacePath: async (id: string) => path.dirname(id === DOCS ? docs : home),
      ensureRemotesFetched: async () => undefined,
    } as unknown as WorkspaceService;
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("applies its own access.md to the first repository's roles and groups", async () => {
    const svc = service();
    expect(await svc.canRead(DOCS, ENGINEER, 'Guide.md')).toBe(true);
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DOCS, WRITER, 'Guide.md')).toBe(true);
    // The first repository's root rule (read: everyone) does not reach it.
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(false);
    // And its rule does not reach the first repository.
    expect(await svc.canWrite(HOME, WRITER, 'README.md')).toBe(false);
  });

  it('gives no one a role through a roles.yaml or groups.yaml of its own', async () => {
    await write(docs, 'roles.yaml', `roles:\n  Admin:\n    - ${INTRUDER}\n  Engineer:\n    - ${INTRUDER}\n`);
    await write(docs, 'groups.yaml', `groups:\n  Writers:\n    - ${INTRUDER}\n`);
    const svc = service();
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DOCS, INTRUDER, 'Guide.md')).toBe(false);
    expect(await svc.canWrite(DOCS, ADMIN, 'Guide.md')).toBe(true);
    // Saved later, and reported as any save is: still nothing.
    await write(docs, 'groups.yaml', `groups:\n  Writers:\n    - ${INTRUDER}\n    - ${ENGINEER}\n`);
    svc.filesChanged(DOCS, ['groups.yaml']);
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(false);
  });

  it("follows a change to the first repository's roles and groups", async () => {
    const svc = service();
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(false);
    await write(home, 'groups.yaml', `groups:\n  Writers:\n    - ${WRITER}\n    - ${ENGINEER}\n`);
    svc.filesChanged(HOME, ['groups.yaml']);
    expect(await svc.canWrite(DOCS, ENGINEER, 'Guide.md')).toBe(true);
    await write(home, 'roles.yaml', `roles:\n  Admin:\n    - ${ADMIN}\n`);
    svc.filesChanged(HOME, ['roles.yaml']);
    expect(await svc.canRead(DOCS, ENGINEER, 'Guide.md')).toBe(true); // a writer still
    await write(home, 'groups.yaml', `groups:\n  Writers:\n    - ${WRITER}\n`);
    svc.filesChanged(HOME, ['groups.yaml']);
    expect(await svc.canRead(DOCS, ENGINEER, 'Guide.md')).toBe(false);
  });

  it("follows a change to its own access.md, and is refused when the first repository's roles cannot be read", async () => {
    const svc = service();
    await write(docs, 'access.md', '---\n---\nread:\n  - everyone\n');
    svc.filesChanged(DOCS, ['access.md']);
    expect(await svc.canRead(DOCS, INTRUDER, 'Guide.md')).toBe(true);
    await fs.rm(path.join(home, 'roles.yaml'));
    svc.invalidate(HOME);
    await expect(svc.canRead(DOCS, INTRUDER, 'Guide.md')).rejects.toThrow(/roles\.yaml/);
  });

  it("answers at a commit with the first repository's roles, and not with a roles.yaml the commit carries", async () => {
    await write(docs, 'roles.yaml', `roles:\n  Admin:\n    - ${INTRUDER}\n`);
    git(docs, 'init', '-q', '-b', 'main');
    git(docs, 'add', '-A');
    git(docs, 'commit', '-q', '-m', 'first');
    const commit = git(docs, 'rev-parse', 'HEAD');
    const svc = service();
    expect(await svc.canWriteAtRef(DOCS, commit, WRITER, 'Guide.md')).toBe(true);
    expect(await svc.canWriteAtRef(DOCS, commit, ADMIN, 'Guide.md')).toBe(true);
    expect(await svc.canWriteAtRef(DOCS, commit, INTRUDER, 'Guide.md')).toBe(false);
    // The same commit, after the group changed in the first repository.
    await write(home, 'groups.yaml', 'groups:\n  Writers: []\n');
    svc.filesChanged(HOME, ['groups.yaml']);
    expect(await svc.canWriteAtRef(DOCS, commit, WRITER, 'Guide.md')).toBe(false);
  });
});
