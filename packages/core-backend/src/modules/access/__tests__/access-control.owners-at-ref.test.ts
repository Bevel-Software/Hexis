import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { realDisk } from '../../../__tests__/real-disk.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { AccessControlService } from '../access-control.service.js';
import { DIRECTORY_SYNC_BOT_EMAIL } from '../directory-sync-bot.js';

const execFileAsync = promisify(execFile);
const KB_DIR = 'knowledge-base';

/**
 * `eligibleOwnersForPathsAtRef`: who holds `owner` on each of a request's
 * paths at the target, against a REAL git repository (the at-ref read is one
 * `git cat-file --batch`). The same resolution as the writers' batch, for the
 * `owner` verb — and the Admin floor, which confers write and read, never
 * makes anyone an owner.
 */
describe('AccessControlService.eligibleOwnersForPathsAtRef', () => {
  let root: string;
  let svc: AccessControlService;
  const workspaceId = 'ws-owners-at-ref';

  const SALES = 'KnowledgeBase/Sales/Deal.md';
  const PILOT = 'KnowledgeBase/Pilot/Plan.md';
  const LEADS = 'KnowledgeBase/Leads/List.md';
  const LEGAL = 'KnowledgeBase/Legal/Terms.md';
  const OPEN = 'KnowledgeBase/Open/Note.md';
  const ADMINS = 'KnowledgeBase/Admins/Runbook.md';

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bevel-owners-at-ref-'));
    const workspaceDir = path.join(root, workspaceId);
    const repo = path.join(workspaceDir, KB_DIR);
    const files: Record<string, string> = {
      'roles.yaml': 'roles:\n  Admin:\n    - admin@x.io\n  Legal:\n    - lou@x.io\n    - lee@x.io\n',
      'groups.yaml': 'groups:\n  Sales Leads:\n    - carol@x.io\n    - alice@x.io\n',
      // Writers everywhere, an owner nowhere at the root: Admin holds the
      // write floor, never owner.
      'access.md': '---\nwrite:\n  - everyone\n---\n',
      'KnowledgeBase/Sales/access.md': '---\nowner:\n  - Alice <alice@x.io>\n---\n',
      [SALES]: '# deal\n',
      [PILOT]: '# plan\n',
      'KnowledgeBase/Leads/access.md': '---\nowner:\n  - group/Sales Leads\n---\n',
      [LEADS]: '# list\n',
      'KnowledgeBase/Legal/access.md': '---\nowner:\n  - role/Legal\n---\n',
      [LEGAL]: '# terms\n',
      'KnowledgeBase/Open/access.md': '---\nowner:\n  - everyone\n---\n',
      [OPEN]: '# note\n',
      'KnowledgeBase/Admins/access.md': '---\nowner:\n  - Admin\n---\n',
      [ADMINS]: '# runbook\n',
    };
    for (const [rel, contents] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
      await fs.writeFile(path.join(repo, rel), contents);
    }
    const git = (...args: string[]) => execFileAsync('git', ['-C', repo, ...args]);
    await execFileAsync('git', ['init', '-q', '-b', 'main', repo]);
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'seed');

    const stub = {
      getWorkspacePath: async () => workspaceDir,
      ensureRemotesFetched: async () => undefined,
    } as unknown as WorkspaceService;
    svc = new AccessControlService(stub, KB_DIR, realDisk());
  });

  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('answers each path\'s owners: a named person, nobody, a group and a role expanded to their members', async () => {
    const owners = await svc.eligibleOwnersForPathsAtRef(workspaceId, 'main', [SALES, PILOT, LEADS, LEGAL]);
    expect(owners).not.toBeNull();
    expect([...owners!.get(SALES)!.emails]).toEqual(['alice@x.io']);
    expect(owners!.get(PILOT)!.emails.size).toBe(0);
    expect(owners!.get(PILOT)!.roles).toEqual([]);
    expect([...owners!.get(LEADS)!.emails].sort()).toEqual(['alice@x.io', 'carol@x.io']);
    expect([...owners!.get(LEGAL)!.emails].sort()).toEqual(['lee@x.io', 'lou@x.io']);
  });

  it('the Admin write floor makes nobody an owner; an access.md naming Admin under `owner` does', async () => {
    const owners = await svc.eligibleOwnersForPathsAtRef(workspaceId, 'main', [PILOT, ADMINS]);
    expect(owners!.get(PILOT)!.emails.has('admin@x.io')).toBe(false);
    expect(owners!.get(PILOT)!.roles).not.toContain('Admin');
    expect(owners!.get(ADMINS)!.roles).toContain('Admin');
    expect(owners!.get(ADMINS)!.emails.has('admin@x.io')).toBe(true);
    // The writers of the same path still carry the floor: who may approve is unchanged.
    const writers = await svc.eligibleWritersForPathsAtRef(workspaceId, 'main', [PILOT]);
    expect(writers!.get(PILOT)!.emails.has('admin@x.io')).toBe(true);
  });

  it('`owner: everyone` reads as the `everyone` row', async () => {
    const owners = await svc.eligibleOwnersForPathsAtRef(workspaceId, 'main', [OPEN]);
    expect(owners!.get(OPEN)!.roles).toContain('everyone');
  });

  it('the machine-owned `synced-groups.yaml` keeps the sync bot as its writer, never its owner: owners agree with canOwner', async () => {
    const SYNCED = 'synced-groups.yaml';
    const owners = await svc.eligibleOwnersForPathsAtRef(workspaceId, 'main', [SYNCED]);
    // The root names no owner, so nobody owns it — the bot included.
    expect(owners!.get(SYNCED)!.emails.size).toBe(0);
    expect(await svc.canOwner(workspaceId, DIRECTORY_SYNC_BOT_EMAIL, SYNCED)).toBe(false);
    const writers = await svc.eligibleWritersForPathsAtRef(workspaceId, 'main', [SYNCED]);
    expect([...writers!.get(SYNCED)!.emails]).toEqual([DIRECTORY_SYNC_BOT_EMAIL]);
  });

  it('names the members of each holder role for display, and marks the Admin role', async () => {
    const writers = await svc.eligibleWritersForPathsAtRef(workspaceId, 'main', [LEGAL, LEADS]);
    const legal = writers!.get(LEGAL)!.roleMembers!;
    // The `owner: role/Legal` grant confers write, so the role names its
    // members from the same eligible set the gate answers from.
    expect(legal.find((m) => m.role === 'Legal')).toEqual({ role: 'Legal', admin: false, emails: ['lee@x.io', 'lou@x.io'] });
    expect(legal.find((m) => m.role === 'Admin')).toEqual({ role: 'Admin', admin: true, emails: ['admin@x.io'] });
    expect(legal.find((m) => m.role === 'everyone')?.emails).toEqual([]);
    // A group is named by its members too.
    const leads = writers!.get(LEADS)!.roleMembers!;
    expect(leads.find((m) => m.role === 'Sales Leads')?.emails).toEqual(['alice@x.io', 'carol@x.io']);
  });

  it('answers null for a ref that cannot be resolved', async () => {
    expect(await svc.eligibleOwnersForPathsAtRef(workspaceId, 'origin/no-such-branch', [SALES])).toBeNull();
  });
});
