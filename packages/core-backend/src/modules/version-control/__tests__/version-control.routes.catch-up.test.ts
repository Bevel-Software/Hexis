import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isOwnSuggestionsBranch,
  suggestionsBranchPrefixFor,
  type AuthUser,
  type IVersionControlService,
  type MergeBranchOutcome,
} from '@bevel-software/platform-shared';
import type { IAccessControl } from '../../access/index.js';
import type { AuthService } from '../../auth/index.js';
import type { WorkspaceService } from '../../workspace/index.js';
import { VersionControlEventBus } from '../event-bus.js';
import { createVersionControlRoutes } from '../version-control.routes.js';

/**
 * The catch-up route merges the default branch into the caller's OWN
 * suggestions branch, and into no other branch. A proposals branch is
 * reused for every next proposal while its request is open, and personal
 * saves land on the default branch directly. Without this, a proposal that
 * moves such a file finds no source on the stale branch.
 */
const ALICE: AuthUser = { id: '11111111-1111-4111-8111-111111111111', email: 'alice@example.com', name: 'Alice' };
const OWN = `${suggestionsBranchPrefixFor(ALICE)}knowledge`;

let server: Server | null = null;
afterEach(async () => {
  const open = server;
  server = null;
  if (open) await new Promise<void>((resolve) => open.close(() => resolve()));
});

async function post(
  branch: string,
  mergeBranch: IVersionControlService['mergeBranch'],
): Promise<{ status: number; body: Record<string, unknown> }> {
  const app = express();
  app.use(express.json());
  app.use('/api', (req, _res, next) => {
    (req as unknown as { userId: string }).userId = ALICE.id;
    next();
  });
  app.use(
    '/api',
    createVersionControlRoutes(
      { mergeBranch } as unknown as IVersionControlService,
      {} as unknown as WorkspaceService,
      { getUserById: vi.fn(async () => ALICE) } as unknown as AuthService,
      new VersionControlEventBus(),
      {} as unknown as IAccessControl,
      'knowledge-base',
      { defaultBranch: 'main' },
    ),
  );
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/api/workflow/branches/${encodeURIComponent(branch)}/catch-up`, {
    method: 'POST',
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('POST /workflow/branches/:name/catch-up', () => {
  it("merges the default branch into the caller's own suggestions branch", async () => {
    const outcome: MergeBranchOutcome = { kind: 'merged', sha: 'abc' };
    const merge = vi.fn(async () => outcome);
    const { status, body } = await post(OWN, merge);
    expect(status).toBe(200);
    expect(body).toEqual({ kind: 'merged', sha: 'abc' });
    expect(merge).toHaveBeenCalledWith(ALICE, 'main', OWN);
  });

  it("refuses another person's suggestions branch and any other branch", async () => {
    const merge = vi.fn(async () => ({ kind: 'merged', sha: 'abc' }) as MergeBranchOutcome);
    expect((await post('suggestions/bob-22222222/knowledge', merge)).status).toBe(403);
    expect((await post('main', merge)).status).toBe(403);
    expect(merge).not.toHaveBeenCalled();
  });

  it('answers a refusal when no default branch is configured', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', (req, _res, next) => {
      (req as unknown as { userId: string }).userId = ALICE.id;
      next();
    });
    app.use(
      '/api',
      createVersionControlRoutes(
        {} as unknown as IVersionControlService,
        {} as unknown as WorkspaceService,
        { getUserById: vi.fn(async () => ALICE) } as unknown as AuthService,
        new VersionControlEventBus(),
        {} as unknown as IAccessControl,
        'knowledge-base',
      ),
    );
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const { port } = server.address() as AddressInfo;
    const res = await fetch(
      `http://127.0.0.1:${port}/api/workflow/branches/${encodeURIComponent(OWN)}/catch-up`,
      { method: 'POST' },
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'No default branch is configured.' });
  });

  it('recognises the caller by the same naming the branch gate uses', () => {
    expect(isOwnSuggestionsBranch(OWN, ALICE)).toBe(true);
  });
});
