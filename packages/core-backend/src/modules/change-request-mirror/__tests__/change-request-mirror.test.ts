import { describe, expect, it } from 'vitest';
import {
  ChangeRequestMirror,
  MERGED_GRACE_MS,
  PullRequestHostError,
  type ChangeRequestMirrorKey,
  type ChangeRequestMirrorPatch,
  type ChangeRequestMirrorRecord,
  type HostPullRequest,
  type HostPullRequestState,
  type IChangeRequestMirrorStore,
  type IPullRequestHost,
  type MirroredChangeRequest,
  type MirroredRepository,
  type PullRequestHostTarget,
} from '../index.js';
import { TOKEN } from './scripted-host.js';

const DOCS: MirroredRepository = {
  id: 'repo-docs',
  key: 'docs',
  source: 'external',
  url: 'https://github.com/acme/docs.git',
  syncDirection: 'both',
  crMirror: 'github',
};

const request = (over: Partial<MirroredChangeRequest> = {}): MirroredChangeRequest => ({
  number: 41,
  title: 'New pricing page',
  description: 'Adds the page.',
  sourceBranch: '~docs~alice/pricing',
  targetBranch: '~docs~main',
  state: 'open',
  settledAt: null,
  ...over,
});

/** The table, in memory. */
class MemoryStore implements IChangeRequestMirrorStore {
  readonly rows = new Map<number, ChangeRequestMirrorRecord>();

  async byNumber(number: number) {
    return this.rows.get(number) ?? null;
  }

  async byNumbers(numbers: readonly number[]) {
    return numbers.flatMap((number) => this.rows.get(number) ?? []);
  }

  async unsettledOf(repositoryId: string) {
    return [...this.rows.values()].filter((row) => row.repositoryId === repositoryId && (row.hostState === null || row.hostState === 'open'));
  }

  async save(key: ChangeRequestMirrorKey, patch: ChangeRequestMirrorPatch) {
    const at = new Date();
    const kept: ChangeRequestMirrorRecord = this.rows.get(key.changeRequestNumber) ?? {
      ...key,
      hostId: null,
      url: null,
      hostState: null,
      mergeCommit: null,
      sentHash: null,
      lastError: null,
      lastErrorAt: null,
      createdAt: at,
      updatedAt: at,
    };
    const given = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
    const next: ChangeRequestMirrorRecord = {
      ...kept,
      ...given,
      lastErrorAt: patch.lastError === undefined ? kept.lastErrorAt : patch.lastError === null ? null : at,
      updatedAt: at,
    };
    this.rows.set(key.changeRequestNumber, next);
    return next;
  }

  async remove(number: number) {
    return this.rows.delete(number);
  }
}

/** A git host, in memory: its pull requests, what it was asked, and a failure to answer with next. */
class MemoryHost implements IPullRequestHost {
  readonly pulls = new Map<string, HostPullRequest & { head: string; base: string; title: string; description: string }>();
  readonly asked: string[] = [];
  failing: Error | null = null;
  private next = 100;

  private answer(call: string): void {
    this.asked.push(call);
    if (this.failing) throw this.failing;
  }

  async open(input: { head: string; base: string; title: string; description: string }) {
    this.answer(`open ${input.head} -> ${input.base}`);
    const existing = [...this.pulls.values()].find((pull) => pull.state === 'open' && pull.head === input.head && pull.base === input.base);
    if (existing) return { ...existing, existed: true };
    const id = String(this.next++);
    const pull = { id, url: `https://github.com/acme/docs/pull/${id}`, state: 'open' as const, mergeCommit: null, ...input };
    this.pulls.set(id, pull);
    return { ...pull, existed: false };
  }

  async update(id: string, text: { title: string; description: string }) {
    this.answer(`update ${id}`);
    this.pulls.set(id, { ...this.pulls.get(id)!, ...text });
  }

  async close(id: string) {
    this.answer(`close ${id}`);
    this.settle(id, 'closed');
  }

  async read(id: string) {
    this.answer(`read ${id}`);
    const { state, mergeCommit, url } = this.pulls.get(id)!;
    return { id, url, state, mergeCommit };
  }

  /** What somebody does on the host itself. */
  settle(id: string, state: HostPullRequestState, mergeCommit: string | null = null): void {
    this.pulls.set(id, { ...this.pulls.get(id)!, state, mergeCommit });
  }
}

function harness(opts: { repository?: MirroredRepository | null; link?: string | null; token?: string | null; outcomes?: boolean } = {}) {
  const store = new MemoryStore();
  const host = new MemoryHost();
  const requests = new Map<number, MirroredChangeRequest>();
  const repository = opts.repository === undefined ? DOCS : opts.repository;
  const order: string[] = [];
  const targets: PullRequestHostTarget[] = [];
  const outcomes = {
    merged: [] as Array<{ number: number; mergeCommit: string | null }>,
    closed: [] as number[],
    /** Whether Hexis could apply the state: false is "the merge has not arrived yet". */
    applies: true,
    failing: null as Error | null,
  };
  const clock = { now: Date.parse('2026-12-13T10:00:00Z') };
  const mirror = new ChangeRequestMirror({
    store,
    changeRequests: {
      byNumber: async (number) => requests.get(number) ?? null,
      openNumbersIn: async (key) =>
        [...requests.values()].filter((r) => r.state === 'open' && r.sourceBranch.startsWith(`~${key}~`)).map((r) => r.number),
    },
    repositoryOf: (key) => (repository && repository.key === key ? repository : null),
    credentialsOf: () => ({
      username: () => 'x-access-token',
      token: () => {
        order.push('token');
        return opts.token === undefined ? TOKEN : opts.token;
      },
      prepare: async () => {
        order.push('prepare');
      },
    }),
    ensurePublished: async (branchRef) => {
      order.push(`published ${branchRef}`);
    },
    linkTo: (number) => (opts.link ? `${opts.link}/change-requests/${number}` : null),
    hostFor: (target) => {
      targets.push(target);
      return host;
    },
    ...(opts.outcomes === false
      ? {}
      : {
          outcomes: {
            merged: async (number, mergeCommit) => {
              outcomes.merged.push({ number, mergeCommit });
              return outcomes.applies;
            },
            closed: async (number) => {
              outcomes.closed.push(number);
              if (outcomes.failing) throw outcomes.failing;
              return outcomes.applies;
            },
          },
        }),
    now: () => clock.now,
  });
  const put = (r: MirroredChangeRequest) => void requests.set(r.number, r);
  return { mirror, store, host, put, order, targets, outcomes, clock, repository: repository ?? DOCS };
}

describe('a change request mirrored as a pull request', () => {
  it('opens the pull request one to one: same title, same description, same branch names', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });

    expect([...h.host.pulls.values()]).toEqual([
      {
        id: '100',
        url: 'https://github.com/acme/docs/pull/100',
        state: 'open',
        mergeCommit: null,
        head: 'alice/pricing',
        base: 'main',
        title: 'New pricing page',
        description: 'Adds the page.',
      },
    ]);
    // The branch is on the host first, and the token is asked for only after it was renewed.
    expect(h.order.slice(0, 3)).toEqual(['published ~docs~alice/pricing', 'prepare', 'token']);
    expect(h.targets).toEqual([{ host: 'github', url: 'https://github.com/acme/docs.git', token: TOKEN }]);
    expect(await h.mirror.linkOf(41)).toEqual({ host: 'github', url: 'https://github.com/acme/docs/pull/100', state: 'open', problem: null });
    expect(await h.mirror.linksOf([41, 42])).toEqual(
      new Map([[41, { host: 'github', url: 'https://github.com/acme/docs/pull/100', state: 'open', problem: null }]]),
    );
  });

  it('adds one line that leads back to Hexis, when the deployment has a public address', async () => {
    const h = harness({ link: 'https://hexis.acme.example' });
    h.put(request());
    h.put(request({ number: 42, description: '', sourceBranch: '~docs~bob/typo' }));
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    await h.mirror.changeRequestOpened({ number: 42, pushPending: false });
    const [first, second] = [...h.host.pulls.values()];
    expect(first.description).toBe('Adds the page.\n\nChange request in Hexis: https://hexis.acme.example/change-requests/41');
    expect(second.description).toBe('Change request in Hexis: https://hexis.acme.example/change-requests/42');
    expect(first.title).toBe('New pricing page');
  });

  it('leaves a repository alone that does not mirror its change requests', async () => {
    for (const repository of [
      { ...DOCS, crMirror: null },
      { ...DOCS, syncDirection: 'hexis' as const },
      { ...DOCS, source: 'managed' as const, url: null },
      null,
    ]) {
      const h = harness({ repository });
      h.put(request());
      await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
      await h.mirror.changeRequestChanged(41);
      if (repository) await h.mirror.exchange(repository);
      expect(h.host.asked).toEqual([]);
      expect(h.store.rows.size).toBe(0);
      expect(await h.mirror.linkOf(41)).toBeNull();
    }
  });

  it('never mirrors a change request of the first repository', async () => {
    const h = harness();
    h.put(request({ sourceBranch: 'alice/pricing', targetBranch: 'main' }));
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    expect(h.host.asked).toEqual([]);
  });

  it('waits for the exchange when the branch could not be pushed as the request was opened', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: true });
    expect(h.host.asked).toEqual([]);
    await h.mirror.exchange(h.repository);
    expect(h.host.asked).toEqual(['open alice/pricing -> main']);
  });

  it('keeps a failure on the row without throwing, and tries again at the next exchange', async () => {
    const h = harness();
    h.put(request());
    h.host.failing = new PullRequestHostError('refused', `GitHub answered 422: the head is not there (${TOKEN})`, 422);
    await expect(h.mirror.changeRequestOpened({ number: 41, pushPending: false })).resolves.toBeUndefined();
    const failed = await h.mirror.linkOf(41);
    expect(failed).toMatchObject({ host: 'github', url: null, state: null });
    expect(failed!.problem).toContain('GitHub answered 422');
    expect(failed!.problem).not.toContain(TOKEN);
    expect(h.store.rows.get(41)!.lastErrorAt).toBeInstanceOf(Date);

    h.host.failing = null;
    await h.mirror.exchange(h.repository);
    expect(await h.mirror.linkOf(41)).toEqual({ host: 'github', url: 'https://github.com/acme/docs/pull/100', state: 'open', problem: null });
  });

  it('records that the repository has no token to reach the host with', async () => {
    const h = harness({ token: null });
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    expect(h.host.asked).toEqual([]);
    expect((await h.mirror.linkOf(41))!.problem).toContain('no access token');
  });

  it('opens pull requests for change requests that were open before the repository was switched to mirroring', async () => {
    const h = harness();
    h.put(request());
    h.put(request({ number: 42, sourceBranch: '~docs~bob/typo', title: 'Fix a typo' }));
    h.put(request({ number: 43, sourceBranch: '~other~carol/x', targetBranch: '~other~main' }));
    h.put(request({ number: 44, sourceBranch: '~docs~dan/old', state: 'closed', settledAt: new Date(0) }));
    await h.mirror.exchange(h.repository);
    expect(h.host.asked).toEqual(['open alice/pricing -> main', 'open bob/typo -> main']);
    expect([...h.store.rows.keys()]).toEqual([41, 42]);
  });

  it('takes over a pull request the host already has for the branches, and then sends its own words', async () => {
    const h = harness();
    h.put(request());
    await h.host.open({ head: 'alice/pricing', base: 'main', title: 'made by hand', description: '' });
    h.host.asked.length = 0;
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    expect(h.store.rows.get(41)).toMatchObject({ hostId: '100', sentHash: null });
    await h.mirror.exchange(h.repository);
    expect(h.host.asked).toEqual(['open alice/pricing -> main', 'read 100', 'update 100']);
    expect(h.host.pulls.get('100')).toMatchObject({ title: 'New pricing page', description: 'Adds the page.' });
  });

  it('sends an edited title and description, and nothing when neither changed', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.host.asked.length = 0;

    await h.mirror.changeRequestChanged(41);
    expect(h.host.asked).toEqual(['read 100']);

    h.put(request({ title: 'Pricing', description: 'Shorter.' }));
    await h.mirror.changeRequestChanged(41);
    expect(h.host.asked).toEqual(['read 100', 'read 100', 'update 100']);
    expect(h.host.pulls.get('100')).toMatchObject({ title: 'Pricing', description: 'Shorter.' });
  });

  it('closes the pull request when the change request is closed in Hexis', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.put(request({ state: 'closed', settledAt: new Date(h.clock.now) }));
    await h.mirror.changeRequestChanged(41);
    expect(h.host.pulls.get('100')!.state).toBe('closed');
    expect((await h.mirror.linkOf(41))!.state).toBe('closed');
    // Settled on both sides: the exchange asks the host nothing more, and Hexis is told nothing.
    h.host.asked.length = 0;
    await h.mirror.exchange(h.repository);
    expect(h.host.asked).toEqual([]);
    expect(h.outcomes.closed).toEqual([]);
  });

  it('retries a close the host did not take', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.put(request({ state: 'closed', settledAt: new Date(h.clock.now) }));
    h.host.failing = new PullRequestHostError('unreachable', 'GitHub could not be reached: timeout');
    await h.mirror.changeRequestChanged(41);
    expect(h.host.pulls.get('100')!.state).toBe('open');
    expect((await h.mirror.linkOf(41))!.problem).toContain('could not be reached');

    h.host.failing = null;
    await h.mirror.exchange(h.repository);
    expect(h.host.pulls.get('100')!.state).toBe('closed');
    expect(await h.mirror.linkOf(41)).toMatchObject({ state: 'closed', problem: null });
  });

  it('leaves the pull request of a request merged in Hexis for the host to mark merged', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.put(request({ state: 'merged', settledAt: new Date(h.clock.now) }));

    // Right after the merge the host may not have noticed the pushed target yet.
    await h.mirror.changeRequestChanged(41);
    expect(h.host.pulls.get('100')!.state).toBe('open');

    // It has by the next exchange: recorded, not closed.
    h.host.settle('100', 'merged', 'abc123');
    h.clock.now += 5 * 60_000;
    await h.mirror.exchange(h.repository);
    expect(h.host.asked.filter((call) => call.startsWith('close'))).toEqual([]);
    expect(h.store.rows.get(41)).toMatchObject({ hostState: 'merged', mergeCommit: 'abc123' });
    // Hexis merged it itself: nothing comes back.
    expect(h.outcomes.merged).toEqual([]);
  });

  it('closes the pull request of a request merged in Hexis when the host still shows it open later', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.put(request({ state: 'merged', settledAt: new Date(h.clock.now) }));

    h.clock.now += MERGED_GRACE_MS - 1;
    await h.mirror.exchange(h.repository);
    expect(h.host.pulls.get('100')!.state).toBe('open');

    h.clock.now += 1;
    await h.mirror.exchange(h.repository);
    expect(h.host.pulls.get('100')!.state).toBe('closed');
  });

  it('hands a merge made on the host to Hexis, with its merge commit', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.host.settle('100', 'merged', 'abc123');
    await h.mirror.exchange(h.repository);
    expect(h.outcomes.merged).toEqual([{ number: 41, mergeCommit: 'abc123' }]);
    expect(await h.mirror.linkOf(41)).toMatchObject({ state: 'merged', problem: null });
  });

  it('asks Hexis again at the next exchange while the merge has not arrived, without asking the host again', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.host.settle('100', 'merged', 'abc123');
    h.outcomes.applies = false;
    await h.mirror.exchange(h.repository);
    h.host.asked.length = 0;
    await h.mirror.exchange(h.repository);
    expect(h.host.asked).toEqual([]);
    expect(h.outcomes.merged).toHaveLength(2);

    // Applied: the request is merged in Hexis, and the mirror is done with it.
    h.put(request({ state: 'merged', settledAt: new Date(h.clock.now) }));
    await h.mirror.exchange(h.repository);
    expect(h.outcomes.merged).toHaveLength(2);
    expect(h.host.asked).toEqual([]);
  });

  it('hands a close made on the host to Hexis', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.host.settle('100', 'closed');
    await h.mirror.exchange(h.repository);
    expect(h.outcomes.closed).toEqual([41]);
    expect(h.outcomes.merged).toEqual([]);
    expect((await h.mirror.linkOf(41))!.state).toBe('closed');
  });

  it('records a state decided on the host on the row alone when nothing applies it', async () => {
    const h = harness({ outcomes: false });
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.host.settle('100', 'merged', 'abc123');
    await h.mirror.exchange(h.repository);
    expect(h.store.rows.get(41)).toMatchObject({ hostState: 'merged', mergeCommit: 'abc123', lastError: null });
  });

  it('keeps a failure to apply the host\'s state, and tries again', async () => {
    const h = harness();
    h.put(request());
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    h.host.settle('100', 'closed');
    h.outcomes.failing = new Error('the database went away');
    await h.mirror.exchange(h.repository);
    expect(await h.mirror.linkOf(41)).toMatchObject({ state: 'closed', problem: 'the database went away' });
    h.outcomes.failing = null;
    await h.mirror.exchange(h.repository);
    expect(h.outcomes.closed).toEqual([41, 41]);
    expect(await h.mirror.linkOf(41)).toMatchObject({ state: 'closed', problem: null });
    // The host said it once. It is not asked a second time.
    expect(h.host.asked.filter((call) => call.startsWith('read'))).toHaveLength(1);
  });

  it('stops an exchange at the first sign that the host is away', async () => {
    const h = harness();
    h.put(request());
    h.put(request({ number: 42, sourceBranch: '~docs~bob/typo' }));
    h.put(request({ number: 43, sourceBranch: '~docs~carol/x' }));
    h.host.failing = new PullRequestHostError('unreachable', 'GitHub could not be reached: timeout');
    await h.mirror.exchange(h.repository);
    expect(h.host.asked).toHaveLength(1);
    expect([...h.store.rows.keys()]).toEqual([41]);
  });

  it('goes on past a refusal that concerns one pull request only', async () => {
    const h = harness();
    h.put(request());
    h.put(request({ number: 42, sourceBranch: '~docs~bob/typo' }));
    h.host.failing = new PullRequestHostError('refused', 'GitHub answered 422: no commits between main and the head', 422);
    await h.mirror.exchange(h.repository);
    expect(h.host.asked).toHaveLength(2);
  });

  it('forgets a pull request that was never opened once its change request is settled', async () => {
    const h = harness();
    h.put(request());
    h.host.failing = new PullRequestHostError('refused', 'GitHub answered 422', 422);
    await h.mirror.changeRequestOpened({ number: 41, pushPending: false });
    expect(h.store.rows.has(41)).toBe(true);
    h.host.failing = null;
    h.put(request({ state: 'closed', settledAt: new Date(h.clock.now) }));
    await h.mirror.exchange(h.repository);
    expect(h.store.rows.has(41)).toBe(false);
    expect(h.host.pulls.size).toBe(0);
  });

  it('leaves a pull request alone that was mirrored to another host before the setting changed', async () => {
    const h = harness({ repository: { ...DOCS, crMirror: 'gitlab' } });
    h.put(request());
    await h.store.save({ changeRequestNumber: 41, repositoryId: 'repo-docs', host: 'github' }, { hostId: '7', url: 'u', hostState: 'open' });
    await h.mirror.exchange(h.repository);
    await h.mirror.changeRequestChanged(41);
    expect(h.host.asked).toEqual([]);
    expect(h.store.rows.get(41)).toMatchObject({ host: 'github', hostId: '7' });
  });
});
