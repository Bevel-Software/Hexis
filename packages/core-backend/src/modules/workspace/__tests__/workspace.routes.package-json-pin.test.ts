import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, IVersionControlService } from '@bevel-software/platform-shared';
import { testKbContext } from '../../../__tests__/kb-context.js';
import { newWorkspaceService } from '../../../__tests__/workspace-service.js';
import { workspaceIdForBranch } from '../../../shared/workspace-id.js';
import type { IAccessControl } from '../../access/index.js';
import type { ICreatorAccess } from '../../access-model/index.js';
import { AccessDeniedError, toKbRelative } from '../../access-model/index.js';
import type { IAdminAccessService } from '../../admin/index.js';
import type { AuthService } from '../../auth/index.js';
import type { VersionControlEventBus } from '../../version-control/index.js';
import { NodeFs } from '../../kb-fs/node-fs.js';
import { makePackageJsonPinTransform } from '../../kb-fs/package-json-pin.js';
import { createWorkspaceRoutes } from '../workspace.routes.js';
import { WorkspaceService } from '../workspace.service.js';

const KB = 'knowledge-base';
const WS = workspaceIdForBranch('feature-pin');
const USER: AuthUser = { id: 'user-1', email: 'alice@example.com', name: 'Alice' };
const MANIFEST = `${KB}/scripts/package.json`;
const LOCK = `${KB}/scripts/package-lock.json`;
const SAVED = '{"dependencies":{"a":"1.0.0"}}';
const RANGE = '{"dependencies":{"a":"^1.0.0"}}';

describe.each(['editor', 'upload'] as const)('%s package.json pinning', (surface) => {
  let root: string;
  let server: Server;
  let baseUrl: string;
  let service: WorkspaceService;
  let beforeAcquire: (() => Promise<void>) | undefined;
  const pending = new Set<string>();
  const held = new Set<string>();
  const planForCreate = vi.fn();
  const releaseLockNoCommit = vi.fn();
  const releaseLockUntouched = vi.fn();
  /** The at-ref write verdicts the route's preflight gate and the lock's write rule both ask. */
  const canWriteBatchAtRef = vi.fn(async () => null);
  const absolute = (p: string) => path.join(root, WS, p);

  const save = (content: string, file = MANIFEST) => {
    const url = `${baseUrl}/api/workspace/${WS}/${surface === 'editor' ? 'file' : 'upload'}?path=${encodeURIComponent(file)}`;
    return fetch(url, surface === 'editor'
      ? { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) }
      : { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: content });
  };

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'package-json-pin-route-'));
    await fs.mkdir(absolute(`${KB}/.git`), { recursive: true });
    service = newWorkspaceService(root, 'https://example.invalid/kb.git', testKbContext({ kbDirName: KB }), new NodeFs());
    service.setWriteTransform(makePackageJsonPinTransform());
    beforeAcquire = undefined;
    pending.clear();
    held.clear();
    planForCreate.mockReset().mockResolvedValue(null);
    releaseLockNoCommit.mockReset().mockImplementation(async (_w: string, _b: string, p: string) => {
      // Model discarding to HEAD. A refused save must never discard the
      // earlier save whose bytes and pending commit still belong together.
      await fs.writeFile(absolute(p), 'HEAD');
      held.delete(p);
    });
    releaseLockUntouched.mockReset().mockImplementation(async (_w: string, _b: string, p: string) => {
      held.delete(p);
    });
    const acquireLock = vi.fn(async (_w: string, _b: string, p: string) => {
      await beforeAcquire?.();
      // The lock's write rule, as the real `acquireLock` applies it: the
      // at-ref verdict `acquireLock` itself consults, refused with its own
      // 403. `canWriteBatchAtRef` answers null (no rules) unless a test says
      // otherwise, so the tests below are about ordering, not about access.
      const rel = toKbRelative(p, KB) ?? p;
      const verdicts = await canWriteBatchAtRef(WS, 'HEAD', USER.email, [rel]);
      if (verdicts && verdicts.get(rel) !== true) {
        throw new AccessDeniedError({ path: p, eligibleRoles: ['Admin'], eligibleUsers: [] });
      }
      held.add(p);
      return { acquired: true, lock: { holderUserId: USER.id, holderName: USER.name, acquiredAt: '', expiresAt: '' } };
    });
    const versionControl = {
      getLock: vi.fn(async (_w: string, _b: string, p: string) =>
        held.has(p) ? { holderUserId: USER.id } : null),
      acquireLock,
      releaseLock: vi.fn(async (_w: string, _b: string, p: string) => {
        pending.add(p);
        held.delete(p);
        return null;
      }),
      releaseLockNoCommit,
      releaseLockUntouched,
      heartbeatLock: vi.fn(async (_w: string, _b: string, p: string) => {
        const calls = acquireLock.mock.calls;
        for (let i = calls.length - 1; i >= 0; i--) {
          if (calls[i]![2] === p) return ((await acquireLock.mock.results[i]!.value) as { lock?: unknown }).lock ?? {};
        }
        return {};
      }),
      commitFileWhileLocked: vi.fn(),
      commitChanges: vi.fn().mockResolvedValue({}),
    } as unknown as IVersionControlService;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.userId = USER.id;
      next();
    });
    app.use('/api', createWorkspaceRoutes(
      service,
      { getUserById: async () => USER } as unknown as AuthService,
      versionControl,
      { emit: vi.fn() } as unknown as VersionControlEventBus,
      { canRead: async () => true, canWriteBatchAtRef } as unknown as IAccessControl,
      testKbContext({ kbDirName: KB }),
      { planForCreate, noteAccessFileWritten: vi.fn() } as unknown as ICreatorAccess,
      { isAdmin: async () => true } as unknown as IAdminAccessService,
      new NodeFs(),
    ));
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    await fs.rm(root, { recursive: true, force: true });
  });

  it('keeps an accepted save and its pending commit when a later save cannot be pinned', async () => {
    // Given
    expect((await save(SAVED)).status).toBe(200);
    expect(pending.has(MANIFEST)).toBe(true);

    // When
    const refused = await save(RANGE);

    // Then
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ kind: 'package-json-unpinned' });
    expect(await fs.readFile(absolute(MANIFEST), 'utf8')).toBe(SAVED);
    expect(pending.has(MANIFEST)).toBe(true);
    expect(held.size).toBe(0);
    expect(releaseLockNoCommit).not.toHaveBeenCalled();
  });

  it('releases untouched when the lockfile disappears after the initial check', async () => {
    // Given
    expect((await save(SAVED)).status).toBe(200);
    await fs.writeFile(absolute(LOCK), JSON.stringify({ packages: { 'node_modules/a': { version: '1.5.0' } } }));
    beforeAcquire = () => fs.rm(absolute(LOCK));

    // When
    const refused = await save(RANGE);

    // Then
    expect(refused.status).toBe(422);
    expect(await fs.readFile(absolute(MANIFEST), 'utf8')).toBe(SAVED);
    expect(pending.has(MANIFEST)).toBe(true);
    expect(held.size).toBe(0);
    expect(releaseLockUntouched).toHaveBeenCalledWith(WS, 'feature-pin', MANIFEST, USER);
    expect(releaseLockNoCommit).not.toHaveBeenCalled();
  });

  it('refuses a new manifest before creating its access grant', async () => {
    // Given
    const folder = `${KB}/KnowledgeBase/New`;
    planForCreate.mockResolvedValue({
      kind: 'seed-access-md',
      wsRelPath: `${folder}/access.md`,
      apply: () => '---\nread:\n  - alice@example.com\n---\n',
    });

    // When
    const refused = await save(RANGE, `${folder}/package.json`);

    // Then
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ kind: 'package-json-unpinned' });
    expect(planForCreate).not.toHaveBeenCalled();
    await expect(fs.access(absolute(folder))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(pending.size).toBe(0);
    expect(held.size).toBe(0);
  });

  it('answers a caller the at-ref write rule refuses with the lock\'s 403, before any pin verdict', async () => {
    // Given: this caller may not write the manifest at all. The pin preflight
    // must not answer them: its 422 says what the branch's lockfile resolves,
    // and that is not a question a caller who cannot write gets to ask.
    canWriteBatchAtRef.mockResolvedValue(new Map([['scripts/package.json', false]]));

    // When
    const refused = await save(RANGE);

    // Then: the authorization refusal, not `package-json-unpinned`.
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ access: { path: MANIFEST } });
  });
});
