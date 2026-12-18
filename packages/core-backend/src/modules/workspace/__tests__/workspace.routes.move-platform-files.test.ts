import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { NodeFs } from '../../kb-fs/node-fs.js';
import type { IVersionControlService } from '@bevel-software/platform-shared';
import type { IAccessControl } from '../../access/index.js';
import type { VersionControlEventBus } from '../../version-control/event-bus.js';
import type { AuthService } from '../../auth/auth.service.js';
import type { IAdminAccessService } from '../../admin/admin.interface.js';
import { createWorkspaceRoutes } from '../workspace.routes.js';
import type { ICreatorAccess } from '../../access-model/creator.js';
import type { WorkspaceService } from '../workspace.service.js';

/**
 * `PATCH /workspace/:id/file` is the one door rename, move and the sidebar's
 * drag all come through. Three rules are stated here: an `access.md` is
 * written by Hexis and is never moved or made by a move; a `.bevelignore`
 * stays in its folder; and in a draft, what has access rules of its own
 * stays where it is.
 */

const KB = 'knowledge-base';
type AccessDeclaration = Awaited<ReturnType<IAccessControl['rulesUnder']>>[number];

const USER_ID = 'user-1';
const USER = { id: USER_ID, email: 'alice@example.com', name: 'Alice' };
const MAIN = '~primary~main';
const DRAFT = '~primary~alice%2Fdraft';
const ACCESS_FILE_SENTENCE =
  'access.md is written by Hexis from the access settings and is not edited; change access in the Share dialog.';

interface Harness {
  server: Server;
  baseUrl: string;
  moveEntry: ReturnType<typeof vi.fn>;
  acquireLock: ReturnType<typeof vi.fn>;
  /** The rules that stand below a folder, by the folder asked about. */
  rules: Map<string, AccessDeclaration[]>;
  /** The paths the caller may not read. */
  unreadable: Set<string>;
  workspaceDir: string;
}

const ruleOn = (governs: string, source: 'folder' | 'file'): AccessDeclaration => ({
  governs,
  source,
  entries: [{ verb: 'read', deny: false, principal: { kind: 'role', role: 'Sales' } }],
});

async function makeHarness(): Promise<Harness> {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'platform-files-'));
  const rules = new Map<string, AccessDeclaration[]>();
  const unreadable = new Set<string>();

  const accessControl = {
    rulesUnder: async (_workspaceId: string, folder: string) => rules.get(folder) ?? [],
    canRead: async (_workspaceId: string, _email: string, p: string) => !unreadable.has(p),
  } as unknown as IAccessControl;

  const moveEntry = vi.fn(async () => undefined);
  const workspaceServiceMock: Partial<WorkspaceService> = {
    getWorkspacePath: vi.fn(async () => workspaceDir),
    // A draft with a checkout: its writes go to it.
    writesToStore: vi.fn(async () => false),
    withFolderTurn: async <T>(_id: string, _dir: string, op: () => Promise<T>) => op(),
    moveEntry: moveEntry as unknown as WorkspaceService['moveEntry'],
  };
  const workspaceService = workspaceServiceMock as WorkspaceService;

  const acquireLock = vi.fn(async () => ({ acquired: true, lock: {} as never }));
  const versionControlServiceMock: Partial<IVersionControlService> = {
    getLock: vi.fn(async () => null),
    acquireLock: acquireLock as unknown as IVersionControlService['acquireLock'],
    releaseLock: vi.fn(async () => undefined as never),
    releaseLockNoCommit: vi.fn(async () => undefined as never),
  };
  const versionControlService = versionControlServiceMock as unknown as IVersionControlService;

  const authService = { getUserById: vi.fn(async () => USER) } as unknown as AuthService;
  const eventBus = { emit: vi.fn() } as unknown as VersionControlEventBus;
  const creatorAccess: ICreatorAccess = { grantForCreate: async () => {} };

  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    (req as unknown as { userId: string }).userId = USER_ID;
    next();
  });
  app.use('/api', createWorkspaceRoutes(
    workspaceService,
    authService,
    versionControlService,
    eventBus,
    accessControl,
    testKbContext({ kbDirName: KB, branchModel: { defaultBranch: MAIN.replace(/^~primary~/, ''), protectedBranches: [MAIN.replace(/^~primary~/, '')] } }),
    creatorAccess,
    { isAdmin: async () => false } as unknown as IAdminAccessService,
    new NodeFs(),
  ));

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return { server, baseUrl: `http://127.0.0.1:${port}`, moveEntry, acquireLock, rules, unreadable, workspaceDir };
}

async function move(h: Harness, oldPath: string, newPath: string, workspaceId = MAIN) {
  const res = await fetch(`${h.baseUrl}/api/workspace/${workspaceId}/file`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oldPath, newPath }),
  });
  return { status: res.status, body: await res.json() as { error?: string; status?: string; kind?: string; path?: string } };
}

describe('PATCH /workspace/:id/file: what a move never takes or makes', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await makeHarness();
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => h.server.close(() => resolve()));
    await fs.rm(h.workspaceDir, { recursive: true, force: true });
  });

  it.each([
    { what: 'a rename of an access.md', from: `${KB}/Sales/access.md`, to: `${KB}/Sales/renamed-access.md`, named: `${KB}/Sales/access.md` },
    { what: 'a move of an access.md into another folder', from: `${KB}/Sales/access.md`, to: `${KB}/Elsewhere/access.md`, named: `${KB}/Sales/access.md` },
    { what: 'a drop of an access.md onto the repository root', from: `${KB}/Sales/access.md`, to: `${KB}/access.md`, named: `${KB}/Sales/access.md` },
    { what: 'a move of the root access.md into a folder', from: `${KB}/access.md`, to: `${KB}/Archive/access.md`, named: `${KB}/access.md` },
    { what: 'a note renamed to access.md', from: `${KB}/Sales/deal.md`, to: `${KB}/Sales/access.md`, named: `${KB}/Sales/access.md` },
    { what: 'a note moved onto the root access.md', from: `${KB}/Sales/deal.md`, to: `${KB}/access.md`, named: `${KB}/access.md` },
  ])('refuses $what with the one sentence, on the main branch and in a draft, before any lock', async ({ from, to, named }) => {
    for (const workspaceId of [MAIN, DRAFT]) {
      const res = await move(h, from, to, workspaceId);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: ACCESS_FILE_SENTENCE, kind: 'access-file-not-edited', path: named });
    }
    expect(h.moveEntry).not.toHaveBeenCalled();
    expect(h.acquireLock).not.toHaveBeenCalled();
  });

  it('refuses a rename, a move and a drop onto the root of a .bevelignore: it stays in its folder', async () => {
    const at = `${KB}/Sales/.bevelignore`;
    for (const to of [`${KB}/Sales/renamed-.bevelignore`, `${KB}/Elsewhere/.bevelignore`, `${KB}/.bevelignore`]) {
      const res = await move(h, at, to);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('.bevelignore is a platform file and stays in its folder.');
    }
    expect(h.moveEntry).not.toHaveBeenCalled();
    expect(h.acquireLock).not.toHaveBeenCalled();
  });

  it('an ordinary file cannot BECOME a .bevelignore, at a free destination or an occupied one', async () => {
    const created = await move(h, `${KB}/Sales/deal.md`, `${KB}/Sales/.bevelignore`);
    expect(created.status).toBe(409);
    expect(created.body.error).toBe('.bevelignore is a platform file name; a move cannot create a platform file.');

    await fs.mkdir(path.join(h.workspaceDir, KB), { recursive: true });
    await fs.writeFile(path.join(h.workspaceDir, KB, '.bevelignore'), '*.tmp\n');
    const onto = await move(h, `${KB}/Sales/deal.md`, `${KB}/.bevelignore`);
    expect(onto.status).toBe(409);
    expect(onto.body.error).toBe('.bevelignore is a platform file name; a move cannot create a platform file.');

    expect(h.moveEntry).not.toHaveBeenCalled();
    expect(h.acquireLock).not.toHaveBeenCalled();
  });

  it('an ordinary file is renamed and moved, under the locks of both ends', async () => {
    const renamed = await move(h, `${KB}/Sales/deal.md`, `${KB}/Sales/contract.md`);
    expect(renamed.status).toBe(200);
    expect(renamed.body).toEqual({ status: 'moved' });
    const moved = await move(h, `${KB}/Sales/contract.md`, `${KB}/Legal/contract.md`);
    expect(moved.status).toBe(200);
    expect(h.moveEntry).toHaveBeenCalledTimes(2);
    expect(h.moveEntry).toHaveBeenCalledWith(MAIN, `${KB}/Sales/deal.md`, `${KB}/Sales/contract.md`, expect.objectContaining({ email: USER.email }));
    // A move takes the two ends' locks as a file's own, never as part of a folder.
    for (const call of h.acquireLock.mock.calls) expect(call).toHaveLength(4);
  });

  it('a roles.yaml and an AGENTS.md, anywhere, are ordinary content and move freely', async () => {
    // Roles are not a file, and the platform's guide is served from code.
    expect((await move(h, `${KB}/Sales/roles.yaml`, `${KB}/Sales/old-roles.yaml`)).status).toBe(200);
    expect((await move(h, `${KB}/roles.yaml`, `${KB}/Sales/roles.yaml`)).status).toBe(200);
    expect((await move(h, `${KB}/Misplaced/roles.yaml`, `${KB}/roles.yaml`)).status).toBe(200);
    expect((await move(h, `${KB}/Sales/AGENTS.md`, `${KB}/Legal/AGENTS.md`)).status).toBe(200);
    expect((await move(h, `${KB}/AGENTS.md`, `${KB}/Handbook/AGENTS.md`)).status).toBe(200);
    expect((await move(h, `${KB}/Sales/deal.md`, `${KB}/AGENTS.md`)).status).toBe(200);
    expect(h.moveEntry).toHaveBeenCalledTimes(6);
  });
});

describe('PATCH /workspace/:id/file: in a draft, what has access rules stays where it is', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await makeHarness();
    // Rules stand on the folder Sales/Deals, on the file Sales/Deals/secret.md
    // and on the file Notes/own.md. Nothing else has rules of its own.
    h.rules.set('', [ruleOn('Notes/own.md', 'file'), ruleOn('Sales/Deals', 'folder'), ruleOn('Sales/Deals/secret.md', 'file')]);
    h.rules.set('Sales', [ruleOn('Sales/Deals', 'folder'), ruleOn('Sales/Deals/secret.md', 'file')]);
    h.rules.set('Sales/Deals', [ruleOn('Sales/Deals/secret.md', 'file')]);
    h.rules.set('Notes', [ruleOn('Notes/own.md', 'file')]);
    // `Legal` is the top folder of a space: the folder above it is in no
    // space and reports nothing, so its rules are found only when asked at it.
    h.rules.set('Legal', [ruleOn('Legal/contract.md', 'file')]);
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => h.server.close(() => resolve()));
    await fs.rm(h.workspaceDir, { recursive: true, force: true });
  });

  const sentence = (p: string) =>
    `"${p}" has access rules of its own, or holds something that has, so it cannot be moved or renamed in a draft; move it on the main branch.`;

  it.each([
    { what: 'a folder with rules of its own', from: 'Sales/Deals', to: 'Sales/Closed' },
    { what: 'a folder that holds a folder with rules', from: 'Sales', to: 'Revenue' },
    { what: 'a file with rules of its own', from: 'Notes/own.md', to: 'Notes/renamed.md' },
    { what: 'a folder that holds a file with rules', from: 'Notes', to: 'Archive/Notes' },
    { what: 'the top folder of a space that holds a file with rules', from: 'Legal', to: 'Contracts' },
  ])('refuses a move or rename of $what, before any lock', async ({ from, to }) => {
    const res = await move(h, `${KB}/${from}`, `${KB}/${to}`, DRAFT);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: sentence(from), kind: 'ruled-move-in-draft', path: from });
    expect(h.moveEntry).not.toHaveBeenCalled();
    expect(h.acquireLock).not.toHaveBeenCalled();
  });

  it('moves the same things on the main branch, where the rules stay with what moves', async () => {
    for (const [from, to] of [['Sales/Deals', 'Sales/Closed'], ['Sales', 'Revenue'], ['Notes/own.md', 'Notes/renamed.md'], ['Notes', 'Archive/Notes']]) {
      expect((await move(h, `${KB}/${from}`, `${KB}/${to}`, MAIN)).status).toBe(200);
    }
    expect(h.moveEntry).toHaveBeenCalledTimes(4);
  });

  it('moves, in a draft, what has no rules and holds nothing that has: a sibling file, a sibling folder, a name that only starts the same', async () => {
    for (const [from, to] of [['Notes/plain.md', 'Notes/plainer.md'], ['Sales/Leads', 'Sales/Prospects'], ['Sales/Deals-old', 'Sales/Old'], ['Notes/own.md.bak', 'Notes/bak.md']]) {
      expect((await move(h, `${KB}/${from}`, `${KB}/${to}`, DRAFT)).status).toBe(200);
    }
    expect(h.moveEntry).toHaveBeenCalledTimes(4);
  });

  it('says nothing about rules to a caller who may not read the source: the lock answers them', async () => {
    h.unreadable.add('Sales/Deals');
    const res = await move(h, `${KB}/Sales/Deals`, `${KB}/Sales/Closed`, DRAFT);
    // This harness's lock lets everyone through. The real one refuses what its caller cannot read.
    expect(res.body.kind).toBeUndefined();
    expect(h.acquireLock).toHaveBeenCalled();
  });
});
