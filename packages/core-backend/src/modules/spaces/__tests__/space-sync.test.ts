import type { BranchSyncOutcome } from '@bevel-software/platform-shared';
import { describe, expect, it } from 'vitest';
import type { RepositoryRecord, RepositorySyncOutcome } from '../../repositories/index.js';
import { SpaceSync } from '../space-sync.js';
import type { SpaceSummary } from '../spaces.service.js';

const repository = (over: Partial<RepositoryRecord>): RepositoryRecord => ({
  id: `id-${over.key ?? 'docs'}`,
  key: 'docs',
  source: 'external',
  url: 'https://git.example.com/acme/docs',
  credentialSealed: null,
  username: null,
  defaultBranch: 'main',
  syncDirection: 'hexis',
  crMirror: null,
  lastSyncCommit: null,
  lastSyncAt: null,
  lastSyncError: null, lastSyncErrorKind: null,
  createdAt: new Date(0),
  createdBy: null,
  ...over,
});

function harness(
  outcomes: Record<string, BranchSyncOutcome | Error | undefined>,
  table: RepositoryRecord[],
  /** The keys of the repositories no space shows. */
  unused: readonly string[] = [],
) {
  const recorded: Array<{ id: string; outcome: RepositorySyncOutcome }> = [];
  const projected: string[] = [];
  const asked: string[] = [];
  const mirrored: string[] = [];
  const space =(id: string, repositoryKey: string | null) => ({ id, name: id, repositoryKey }) as unknown as SpaceSummary;
  const sync = new SpaceSync({
    repositories: {
      list: async () => table,
      byKey: async (key) => table.find((r) => r.key === key) ?? null,
      recordSync: async (id, outcome) => {
        recorded.push({ id, outcome });
      },
    },
    spaces: {
      get: async (id) => (id === 'docs-space' ? space(id, 'docs') : id === 'notes' ? space(id, null) : null),
      list: async () => [space('notes', null), ...table.filter((r) => !unused.includes(r.key)).map((r) => space(`${r.key}-space`, r.key))],
    },
    syncBranch: async (branch) => {
      asked.push(branch);
      const outcome = outcomes[branch];
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    project: async (key) => {
      projected.push(key);
    },
    mirrorChangeRequests: async (record) => {
      // Told after the branch was asked for: what was asked by then is kept beside the key.
      mirrored.push(`${record.key} after ${asked.join(',')}`);
      if (record.key === 'broken') throw new Error('the host is away');
    },
  });
  return { sync, recorded, projected, asked, mirrored };
}

describe('the exchange between a repository and its host', () => {
  it('"Sync now" brings the default branch of the space\'s repository up, records the commit, and brings the nodes along', async () => {
    const h = harness({ '~docs~main': { branch: '~docs~main', outcome: 'updated', from: 'a', to: 'b' } }, [repository({})]);
    const space = await h.sync.syncSpace('docs-space');
    expect(space.id).toBe('docs-space');
    expect(h.asked).toEqual(['~docs~main']);
    expect(h.recorded).toEqual([{ id: 'id-docs', outcome: { commit: 'b', error: null } }]);
    expect(h.projected).toEqual(['docs']);
  });

  it('records what went wrong in words a person can act on, and still brings the nodes along', async () => {
    for (const [outcome, said] of [
      [{ branch: '~docs~main', outcome: 'conflict', conflictedPaths: ['A.md', 'B.md'], error: 'x' }, /touch the same files\.$/],
      [{ branch: '~docs~main', outcome: 'error', error: 'git fetch failed: fatal: Authentication failed in /data/backups/docs' }, /^The host rejected the credentials(?!.*\/data\/)/],
      [{ branch: '~docs~main', outcome: 'error', error: 'cannot lock ref in /data/backups/docs' }, /^The repository could not be brought up to date\. The server log has the full error\.$/],
      [{ branch: '~docs~main', outcome: 'remote-gone' }, /no longer in the repository/],
      [undefined, /not open on this server yet/],
      [new Error('git timed out'), /^This server could not reach the git host/],
    ] as const) {
      const h = harness({ '~docs~main': outcome as BranchSyncOutcome | Error | undefined }, [repository({})]);
      await h.sync.syncRepository('docs');
      expect(h.recorded).toHaveLength(1);
      expect(h.recorded[0]!.outcome.commit).toBeUndefined();
      expect(h.recorded[0]!.outcome.error).toMatch(said);
      expect(h.projected).toEqual(['docs']);
    }
  });

  it('records why it failed as a word the interface acts on, from what git itself said', async () => {
    for (const [outcome, kind] of [
      [{ branch: '~docs~main', outcome: 'conflict', conflictedPaths: ['A.md'], error: 'x' }, 'conflict'],
      [{ branch: '~docs~main', outcome: 'remote-gone' }, 'branch-gone'],
      // The host refused the token: the one failure a new token fixes.
      [{ branch: '~docs~main', outcome: 'error', error: "git fetch failed: fatal: Authentication failed for 'https://github.com/acme/docs.git/'" }, 'credentials'],
      [{ branch: '~docs~main', outcome: 'error', error: 'git fetch failed: fatal: unable to access: Could not resolve host: github.com' }, 'unreachable'],
      [{ branch: '~docs~main', outcome: 'error', error: 'the index is locked' }, 'other'],
      [new Error("fatal: Authentication failed for 'https://github.com/acme/docs.git/'"), 'credentials'],
      [undefined, 'other'],
    ] as const) {
      const h = harness({ '~docs~main': outcome as BranchSyncOutcome | Error | undefined }, [repository({})]);
      await h.sync.syncRepository('docs');
      expect(h.recorded[0]!.outcome.errorKind, JSON.stringify(outcome)).toBe(kind);
    }
  });

  it('refuses a space there is not, and one with no repository', async () => {
    const h = harness({}, [repository({})]);
    await expect(h.sync.syncSpace('nothing')).rejects.toMatchObject({ payload: { kind: 'space-not-found' } });
    await expect(h.sync.syncSpace('notes')).rejects.toMatchObject({ payload: { kind: 'space-has-no-repository' } });
    expect(h.asked).toEqual([]);
  });

  it('checks, every five minutes, only the mirrors edited on both sides, and one that fails does not stop the next', async () => {
    const table = [
      // The first repository: on a host, with its address, as its row now says.
      repository({ key: 'primary', source: 'external', url: 'https://git.example.com/acme/kb' }),
      repository({ key: 'kept', source: 'managed' }),
      repository({ key: 'backup', syncDirection: 'hexis' }),
      repository({ key: 'broken', syncDirection: 'both' }),
      repository({ key: 'shared', syncDirection: 'both' }),
    ];
    const h = harness(
      { '~broken~main': new Error('unreachable'), '~shared~main': { branch: '~shared~main', outcome: 'up-to-date', to: 'c' } },
      table,
    );
    await h.sync.checkAll();
    expect(h.asked).toEqual(['~broken~main', '~shared~main']);
    expect(h.recorded.map((r) => r.id)).toEqual(['id-broken', 'id-shared']);
    expect(h.recorded[1]!.outcome).toEqual({ commit: 'c', error: null });
    const [job] = h.sync.jobs();
    expect(job).toMatchObject({ runs: 'once', everyMs: 5 * 60_000 });
  });

  // The first repository is exchanged with its host by the deployment's own
  // sync (D113): the five-minute check leaves it alone, however its row is synced.
  it('exchanges the first repository in the five-minute check, like any repository on a host edited on both sides', async () => {
    const table = [
      repository({ key: 'primary', source: 'external', url: 'https://git.example.com/acme/kb', syncDirection: 'both' }),
      repository({ key: 'shared', syncDirection: 'both' }),
    ];
    const h = harness({ '~primary~main': { branch: '~primary~main', outcome: 'up-to-date', to: 'b' }, '~shared~main': { branch: '~shared~main', outcome: 'up-to-date', to: 'c' } }, table);
    await h.sync.checkAll();
    expect(h.asked).toEqual(['~primary~main', '~shared~main']);
  });

  it('brings the mirrored pull requests along after each exchange, whatever came of the sync, and survives their failure', async () => {
    const table = [repository({ key: 'broken', syncDirection: 'both' }), repository({ key: 'shared', syncDirection: 'both' })];
    const h = harness(
      { '~broken~main': new Error('unreachable'), '~shared~main': { branch: '~shared~main', outcome: 'up-to-date', to: 'c' } },
      table,
    );
    await h.sync.checkAll();
    expect(h.mirrored).toEqual(['broken after ~broken~main', 'shared after ~broken~main,~shared~main']);
    await h.sync.syncRepository('shared');
    expect(h.mirrored).toHaveLength(3);
  });

  it('leaves alone, at the check, a repository no space shows any more', async () => {
    const table = [repository({ key: 'left', syncDirection: 'both' }), repository({ key: 'shown', syncDirection: 'both' })];
    const h = harness({ '~shown~main': { branch: '~shown~main', outcome: 'up-to-date', to: 'c' } }, table, ['left']);
    await h.sync.checkAll();
    expect(h.asked).toEqual(['~shown~main']);
    expect(h.recorded.map((r) => r.id)).toEqual(['id-shown']);
  });
});
