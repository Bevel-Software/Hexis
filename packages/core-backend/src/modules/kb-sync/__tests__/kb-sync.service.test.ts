import { describe, expect, it, vi } from 'vitest';
import type { BranchSyncOutcome } from '@bevel-software/platform-shared';
import { KbSyncService } from '../kb-sync.service.js';
import type { SyncVersionControlPort, SyncWorkspacePort } from '../kb-sync.interface.js';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function workspaces(branches: string[]): SyncWorkspacePort {
  return {
    listClonedWorkspaces: async () => branches.map((branch) => ({ id: encodeURIComponent(branch), branch })),
  };
}

function updated(branch: string): BranchSyncOutcome {
  return { branch, outcome: 'updated', from: 'aaa', to: 'bbb' };
}

describe('KbSyncService', () => {
  it('answers the sync without waiting for the tidy-up after it', async () => {
    let finish = (): void => undefined;
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string) => updated(decodeURIComponent(id))),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
      // A tidy-up that never ends unless told to — and one that fails.
      tidyAfterSweep: vi
        .fn()
        .mockImplementationOnce(
          () => new Promise((resolve) => (finish = () => resolve({ closedEmpty: 0, removedLeftovers: 0 }))),
        )
        .mockRejectedValueOnce(new Error('boom')),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main']));
    await expect(svc.sync({ branches: 'all' })).resolves.toMatchObject({ status: 'synced' });
    expect(versionControl.tidyAfterSweep).toHaveBeenCalledTimes(1);
    await expect(svc.sync({ branches: 'all' })).resolves.toMatchObject({ status: 'synced' });
    finish();
  });

  it('syncs every known clone for an "all" request and reports unknown branches as not cloned', async () => {
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string) => updated(decodeURIComponent(id))),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 1),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main', 'ali/x']));

    const all = await svc.sync({ branches: 'all' });
    expect(all.status).toBe('synced');
    expect(all.results.map((r) => r.branch)).toEqual(['main', 'ali/x']);
    expect(all.changeRequests.closedDeletedBranch).toBe(1);
    // Every sweep for deleted branches is followed by the leftover cleanup.
    expect(versionControl.tidyAfterSweep).toHaveBeenCalledTimes(1);
    expect(versionControl.syncWorkspaceFromRemote).toHaveBeenCalledWith('ali%2Fx');

    const some = await svc.sync({ branches: ['ali/x', 'juan/other'] });
    expect(some.results).toEqual([updated('ali/x'), { branch: 'juan/other', outcome: 'not-cloned' }]);
  });

  it('a conflict or an error makes the result partial; the other branches still sync', async () => {
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string): Promise<BranchSyncOutcome> =>
        id === 'main'
          ? { branch: 'main', outcome: 'conflict', conflictedPaths: ['a.md'], error: 'msg' }
          : updated(decodeURIComponent(id)),
      ),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main', 'ali/x']));
    const r = await svc.sync({ branches: 'all' });
    expect(r.status).toBe('partial');
    expect(r.results[1]).toEqual(updated('ali/x'));
  });

  it('a failing sweep does not fail the sync', async () => {
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async () => updated('main')),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => {
        throw new Error('origin down');
      }),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main']));
    const r = await svc.sync({ branches: 'all' });
    expect(r.status).toBe('synced');
    expect(r.changeRequests.closedDeletedBranch).toBe(0);
  });

  it('coalesces everything that arrives mid-run into ONE follow-up carrying the union', async () => {
    const gate = deferred<void>();
    // Each run's branches, in order. The first run parks on `gate` so the
    // others arrive mid-run; a new run is recognised by its first branch
    // landing after the gate opened.
    const calls: string[][] = [['']];
    let gateOpened = false;
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string) => {
        const branch = decodeURIComponent(id);
        if (!gateOpened && branch === 'main') {
          await gate.promise;
          gateOpened = true;
          calls[0] = [];
        } else if (gateOpened && calls.length === 1) {
          calls.push([]);
        }
        calls[calls.length - 1].push(branch);
        return updated(branch);
      }),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main', 'ali/x', 'juan/y']));

    const first = svc.sync({ branches: ['main'] });
    // Three requests land while the first is parked on `gate`.
    const second = svc.sync({ branches: ['ali/x'] });
    const third = svc.sync({ branches: ['juan/y'] });
    const fourth = svc.sync({ branches: ['ali/x'] });
    gate.resolve();

    const [r1, r2, r3, r4] = await Promise.all([first, second, third, fourth]);
    expect(r1.results.map((r) => r.branch)).toEqual(['main']);
    // One follow-up, the union, in arrival order — and every mid-run caller
    // answered for the branches IT asked about, never for the others'.
    expect(calls).toEqual([['main'], ['ali/x', 'juan/y']]);
    expect(r2.results.map((r) => r.branch)).toEqual(['ali/x']);
    expect(r3.results.map((r) => r.branch)).toEqual(['juan/y']);
    expect(r4.results.map((r) => r.branch)).toEqual(['ali/x']);
    expect(versionControl.closeChangeRequestsWithDeletedBranches).toHaveBeenCalledTimes(2);
  });

  it('an "all" arriving mid-run absorbs the queued branches', async () => {
    const gate = deferred<void>();
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string) => {
        if (id === 'main') await gate.promise;
        return updated(decodeURIComponent(id));
      }),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main', 'ali/x', 'juan/y']));
    const first = svc.sync({ branches: ['main'] });
    const second = svc.sync({ branches: ['ali/x'] });
    const third = svc.sync({ branches: 'all' });
    gate.resolve();
    await first;
    // The follow-up pulled everything; the "all" caller hears all of it, the
    // one-branch caller only its branch.
    expect((await third).results.map((x) => x.branch)).toEqual(['main', 'ali/x', 'juan/y']);
    expect((await second).results.map((x) => x.branch)).toEqual(['ali/x']);
  });
});

describe('KbSyncService.lastSync', () => {
  it('is null before the first sync, then records when, who and what', async () => {
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string) => updated(decodeURIComponent(id))),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    let clock = 1_000;
    const svc = new KbSyncService(versionControl, workspaces(['main']), () => clock);
    expect(svc.lastSync()).toBeNull();

    await svc.sync({ branches: 'all', by: 'bearer' });
    expect(svc.lastSync()).toEqual({
      at: 1_000,
      by: 'bearer',
      status: 'synced',
      results: [updated('main')],
    });

    clock = 2_000;
    await svc.sync({ branches: ['main'], by: 'admin@example.com' });
    expect(svc.lastSync()).toMatchObject({ at: 2_000, by: 'admin@example.com' });
  });

  it('a coalesced follow-up names everyone who asked for it', async () => {
    const gate = deferred<void>();
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string) => {
        if (id === 'main') await gate.promise;
        return updated(decodeURIComponent(id));
      }),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main', 'ali/x']));
    const first = svc.sync({ branches: ['main'], by: 'bearer' });
    const second = svc.sync({ branches: ['ali/x'], by: 'github-signature' });
    const third = svc.sync({ branches: ['ali/x'], by: 'admin@example.com' });
    gate.resolve();
    await Promise.all([first, second, third]);
    expect(svc.lastSync()?.by).toBe('github-signature, admin@example.com');
  });
});

describe('KbSyncService — a throwing branch step', () => {
  it('becomes an error outcome; the other branches, the sweep and the record all still happen', async () => {
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string) => {
        if (id === 'main') throw new Error('fatal: unable to access https://x:ghp_secret@host/r');
        return updated(decodeURIComponent(id));
      }),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 1),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main', 'ali/x']));
    const r = await svc.sync({ branches: 'all', by: 'bearer' });
    expect(r.status).toBe('partial');
    expect(r.results[0]).toMatchObject({ branch: 'main', outcome: 'error' });
    expect((r.results[0] as { error: string }).error).not.toContain('ghp_secret');
    expect(r.results[1]).toEqual(updated('ali/x'));
    expect(r.changeRequests.closedDeletedBranch).toBe(1);
    expect(svc.lastSync()?.status).toBe('partial');
  });
});

describe('KbSyncService — clones the host no longer has, and clones that cannot be read', () => {
  it('a remote-gone branch is retired through version control, counts as clean, and does not stop the others', async () => {
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string): Promise<BranchSyncOutcome> =>
        id === 'ali%2Fx' ? { branch: 'ali/x', outcome: 'remote-gone' } : updated(decodeURIComponent(id)),
      ),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 1),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['ali/x', 'main']));
    const r = await svc.sync({ branches: 'all' });
    expect(r.status).toBe('synced');
    expect(r.results).toEqual([{ branch: 'ali/x', outcome: 'remote-gone' }, updated('main')]);
    expect(versionControl.retireRemoteGoneClone).toHaveBeenCalledTimes(1);
    expect(versionControl.retireRemoteGoneClone).toHaveBeenCalledWith('ali%2Fx');
  });

  it('a clone that could not be read is that branch’s error, not everyone’s', async () => {
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string) => updated(decodeURIComponent(id))),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const port: SyncWorkspacePort = {
      listClonedWorkspaces: async () => [
        { id: 'main', branch: 'main' },
        { id: 'juan%2Fy', branch: 'juan/y', unreadable: "Could not read this branch's clone: EPERM" },
      ],
    };
    const svc = new KbSyncService(versionControl, port);
    const r = await svc.sync({ branches: 'all' });
    expect(r.status).toBe('partial');
    expect(r.results).toEqual([
      updated('main'),
      { branch: 'juan/y', outcome: 'error', error: "Could not read this branch's clone: EPERM" },
    ]);
    expect(versionControl.syncWorkspaceFromRemote).toHaveBeenCalledTimes(1);
  });
});

describe('KbSyncService — a coalesced caller is judged by its own branches', () => {
  it("branch A's hook is not failed by branch B's conflict in the same follow-up", async () => {
    const gate = deferred<void>();
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string): Promise<BranchSyncOutcome> => {
        if (id === 'main') await gate.promise;
        if (id === 'juan%2Fy') return { branch: 'juan/y', outcome: 'conflict', conflictedPaths: ['a.md'], error: 'msg' };
        return updated(decodeURIComponent(id));
      }),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main', 'ali/x', 'juan/y']));
    const first = svc.sync({ branches: ['main'] });
    const hookA = svc.sync({ branches: ['ali/x'] });
    const hookB = svc.sync({ branches: ['juan/y'] });
    gate.resolve();
    await first;
    const a = await hookA;
    const b = await hookB;
    expect(a).toMatchObject({ status: 'synced', results: [updated('ali/x')] });
    expect(b.status).toBe('partial');
    expect(b.results.map((r) => r.outcome)).toEqual(['conflict']);
    // The record keeps the whole follow-up.
    expect(svc.lastSync()?.results.map((r) => r.branch)).toEqual(['ali/x', 'juan/y']);
  });
});

describe('KbSyncService — a waiter keeps the branches it asked for', () => {
  it('a caller that edits its array after queueing changes nothing about its sync or its answer', async () => {
    const gate = deferred<void>();
    const versionControl: SyncVersionControlPort = {
      syncWorkspaceFromRemote: vi.fn(async (id: string) => {
        if (id === 'main') await gate.promise;
        return updated(decodeURIComponent(id));
      }),
      closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
      tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
      retireRemoteGoneClone: vi.fn(async () => true),
    };
    const svc = new KbSyncService(versionControl, workspaces(['main', 'ali/x', 'juan/y']));
    const first = svc.sync({ branches: ['main'] });
    const asked = ['ali/x'];
    const waiting = svc.sync({ branches: asked });
    asked.push('juan/y');
    asked[0] = 'main';
    gate.resolve();
    await first;
    const r = await waiting;
    expect(r.results.map((x) => x.branch)).toEqual(['ali/x']);
    expect(versionControl.syncWorkspaceFromRemote).not.toHaveBeenCalledWith('juan%2Fy');
  });
});

describe('KbSyncService — branches held with no checkout', () => {
  const versionControl = (): SyncVersionControlPort => ({
    syncWorkspaceFromRemote: vi.fn(async (id: string) => updated(decodeURIComponent(id))),
    closeChangeRequestsWithDeletedBranches: vi.fn(async () => 0),
    tidyAfterSweep: vi.fn(async () => ({ closedEmpty: 0, removedLeftovers: 0 })),
    retireRemoteGoneClone: vi.fn(async () => true),
  });

  it('asks for the named branches that have no clone, and answers with what it is told of them', async () => {
    const store = { sync: vi.fn(async (): Promise<BranchSyncOutcome[]> => [updated('ann/draft')]) };
    const svc = new KbSyncService(versionControl(), workspaces(['main']));
    svc.syncBranchesWithoutCheckoutWith(store);

    const r = await svc.sync({ branches: ['main', 'ann/draft', 'nobody/here'] });
    // A clone is pulled, never asked of the store; a branch the store does not hold stays "not cloned".
    expect(store.sync).toHaveBeenCalledWith(['ann/draft', 'nobody/here']);
    expect(r.results).toEqual([updated('main'), updated('ann/draft'), { branch: 'nobody/here', outcome: 'not-cloned' }]);
    expect(r.status).toBe('synced');
  });

  it('is not asked when every named branch has a clone', async () => {
    const store = { sync: vi.fn(async (): Promise<BranchSyncOutcome[]> => []) };
    const svc = new KbSyncService(versionControl(), workspaces(['main']));
    svc.syncBranchesWithoutCheckoutWith(store);
    await svc.sync({ branches: ['main'] });
    expect(store.sync).not.toHaveBeenCalled();
  });

  it('for "all", adds the drafts that need a person and keeps a clone\'s own answer', async () => {
    const conflict: BranchSyncOutcome = { branch: 'ann/draft', outcome: 'conflict', conflictedPaths: ['a.md'], error: 'conflicts' };
    const store = { sync: vi.fn(async (): Promise<BranchSyncOutcome[]> => [conflict, { branch: 'main', outcome: 'up-to-date', to: 'zzz' }]) };
    const svc = new KbSyncService(versionControl(), workspaces(['main']));
    svc.syncBranchesWithoutCheckoutWith(store);

    const r = await svc.sync({ branches: 'all' });
    expect(store.sync).toHaveBeenCalledWith('all');
    expect(r.results).toEqual([updated('main'), conflict]);
    expect(r.status).toBe('partial');
  });

  it('a store that throws is an error for the branches asked of it, never "not cloned"; the clones still sync', async () => {
    const store = { sync: vi.fn(async (): Promise<BranchSyncOutcome[]> => Promise.reject(new Error('boom'))) };
    const svc = new KbSyncService(versionControl(), workspaces(['main']));
    svc.syncBranchesWithoutCheckoutWith(store);
    const r = await svc.sync({ branches: ['main', 'ann/draft'] });
    expect(r.results).toEqual([updated('main'), { branch: 'ann/draft', outcome: 'error', error: expect.stringContaining('boom') }]);
    expect(r.status).toBe('partial');
  });
});
