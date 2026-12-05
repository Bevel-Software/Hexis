import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { VersionControlEvent, VersionControlEventPayload } from '@bevel-software/platform-shared';
import {
  VersionControlEventBus,
  createEventsRoutes,
  EventDelivery,
  createEventAccess,
  type EventAccess,
  type ChangeRequestFacts,
  type EventViewer,
} from '../index.js';
import { hashEmail } from '../../../shared/email-identity.js';

/** What a `git-sync-failed` says in place of git's words. */
const REDACTED_REASON = 'The last push did not land.';
/** What a push-gate refusal says to a person who may not read its file. */
const UNNAMED_PLATFORM_REFUSAL =
  `The platform's access check refused the push of "main": an unshared commit on it changes a file you may not read, ` +
  `which neither its author nor the person sharing may write there; someone who may write that file can share the branch.`;

/**
 * The events route writes an event to a session only when the session's
 * person may read what it names. Two people watch one workspace: Alice may
 * read `Finance/`, Bob may not. Bob still hears everything outside it.
 */

const WS = 'main';
const FINANCE = 'knowledge-base/Finance/Budget.md';
const PUBLIC = 'knowledge-base/Public/Notes.md';
/** The same two files as a request names them: KB-repo-relative. */
const FINANCE_REPO = 'Finance/Budget.md';
const PUBLIC_REPO = 'Public/Notes.md';
/** Request #7 changes only `Finance/`; #8 changes `Public/`; #9 is Bob's own, into `Finance/` only. */
const FINANCE_REQUEST = 7;
const PUBLIC_REQUEST = 8;
const BOBS_FINANCE_REQUEST = 9;

const USERS: Record<string, { email: string }> = {
  alice: { email: 'alice@example.com' },
  bob: { email: 'bob@example.com' },
  /** A deployment admin. Admin status grants nothing here: events are about what a person may read. */
  root: { email: 'root@example.com' },
  /** Reads the root, like Alice, but not `Finance/`: a folder denied below a readable root. */
  carol: { email: 'carol@example.com' },
};

/** The requests as the request list judges them. */
const REQUESTS: Record<number, ChangeRequestFacts> = {
  [FINANCE_REQUEST]: { base: 'main', authorId: hashEmail('alice@example.com'), touchedNodeFiles: [{ path: FINANCE_REPO }] },
  [PUBLIC_REQUEST]: { base: 'main', authorId: hashEmail('alice@example.com'), touchedNodeFiles: [{ path: PUBLIC_REPO }] },
  [BOBS_FINANCE_REQUEST]: { base: 'main', authorId: hashEmail('bob@example.com'), touchedNodeFiles: [{ path: FINANCE_REPO }] },
};

/** Fake of the access service the file routes use, and of the change-request scope the tools use. */
function fakeAccess(): EventAccess & { grantBob: () => void; revokeBob: () => void } {
  let bobReadsFinance = false;
  const reads = (email: string, path: string) =>
    !path.includes('Finance/') || (email === USERS.bob!.email ? bobReadsFinance : email !== USERS.carol!.email);
  return {
    grantBob: () => {
      bobReadsFinance = true;
    },
    revokeBob: () => {
      bobReadsFinance = false;
    },
    mayReadPath: async (_ws, email, path) => reads(email, path),
    mayReadRepoPath: async (_ws, email, repoPath) =>
      repoPath === '' ? email !== USERS.bob!.email : reads(email, `knowledge-base/${repoPath}`),
    readableAtTarget: async (_target, email, repoPaths) =>
      new Set(repoPaths.filter((p) => reads(email, `knowledge-base/${p}`))),
    readableAtBase: async (_base, email, repoPaths) =>
      new Set(repoPaths.filter((p) => reads(email, `knowledge-base/${p}`))),
    changeRequest: async (number) => REQUESTS[number] ?? null,
  };
}

const servers: HttpServer[] = [];
const streams: AbortController[] = [];
afterEach(() => {
  for (const s of streams.splice(0)) s.abort();
  for (const s of servers.splice(0)) s.close();
});

function listen(bus: VersionControlEventBus, access: EventAccess): string {
  const app = express();
  const auth: express.RequestHandler = (req, res, next) => {
    const user = USERS[String(req.headers['x-test-user'])];
    if (!user) {
      res.status(401).end();
      return;
    }
    req.userId = String(req.headers['x-test-user']);
    req.userEmail = user.email;
    next();
  };
  app.use('/api', createEventsRoutes(bus, auth, new EventDelivery(access)));
  const server = app.listen(0);
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

interface Stream {
  events: VersionControlEvent[];
  /** Resolves once an event matching `pred` has arrived. */
  until: (pred: (e: VersionControlEvent) => boolean) => Promise<void>;
}

/** `lastEventId` is what a browser sends back on reconnect: the id of a frame, `<bus mark>:<n>`. */
async function open(base: string, user: string, sessionId: string, lastEventId?: string): Promise<Stream> {
  const abort = new AbortController();
  streams.push(abort);
  const res = await fetch(`${base}/api/events?session=${sessionId}`, {
    headers: { 'x-test-user': user, ...(lastEventId ? { 'last-event-id': lastEventId } : {}) },
    signal: abort.signal,
  });
  expect(res.status).toBe(200);
  const events: VersionControlEvent[] = [];
  const waiters: Array<{ pred: (e: VersionControlEvent) => boolean; resolve: () => void }> = [];
  void (async () => {
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, end);
          buf = buf.slice(end + 2);
          const data = frame.split('\n').find((l) => l.startsWith('data: '));
          if (!data) continue;
          const event = JSON.parse(data.slice('data: '.length)) as VersionControlEvent;
          events.push(event);
          for (const w of [...waiters]) {
            if (w.pred(event)) {
              waiters.splice(waiters.indexOf(w), 1);
              w.resolve();
            }
          }
        }
      }
    } catch {
      // aborted at teardown
    }
  })();
  return {
    events,
    until: (pred) =>
      events.some(pred) ? Promise.resolve() : new Promise((resolve) => waiters.push({ pred, resolve })),
  };
}

async function focus(base: string, user: string, sessionId: string): Promise<void> {
  const res = await fetch(`${base}/api/events/${sessionId}/focus`, {
    method: 'POST',
    headers: { 'x-test-user': user, 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: WS }),
  });
  expect(res.status).toBe(200);
}

const fileChanged = (path: string): VersionControlEventPayload => ({
  kind: 'file-changed',
  workspaceId: WS,
  branch: WS,
  path,
  newSha: 'abc',
  byUserId: 'alice',
  byUserName: 'Alice',
});
const lockAcquired = (path: string): VersionControlEventPayload => ({
  kind: 'lock-acquired',
  workspaceId: WS,
  branch: WS,
  path,
  holderUserId: 'alice',
  holderName: 'Alice',
});
const lockReleased = (path: string): VersionControlEventPayload => ({ kind: 'lock-released', workspaceId: WS, branch: WS, path });
const approval = (number: number, path: string): VersionControlEventPayload => ({
  kind: 'approval-changed',
  number,
  path,
  targetBranch: 'main',
  approverUserId: 'alice',
  change: 'added',
});
const opened = (number: number): VersionControlEventPayload => ({
  kind: 'change-request-opened',
  number,
  source: 'alice/draft',
  target: 'main',
  authorIdHash: null,
});
const documentUnreadable = (path: string): VersionControlEventPayload => ({
  kind: 'document-unreadable',
  workspaceId: WS,
  path,
  reason: 'could not be parsed as a PDF (Invalid XRef stream header)',
});
/** Something everybody on the workspace may have; once it arrives, everything emitted before it was judged. */
const SENTINEL: VersionControlEventPayload = { kind: 'fs-tree-changed', workspaceId: WS, branch: WS };
const isSentinel = (e: VersionControlEvent) => e.kind === 'fs-tree-changed';

/** Emit `payloads`, then the sentinel, and wait for it on every stream. */
async function emitAndSettle(bus: VersionControlEventBus, payloads: VersionControlEventPayload[], ...on: Stream[]) {
  for (const p of payloads) bus.emit(p);
  const sentinel = bus.emit(SENTINEL);
  await Promise.all(on.map((s) => s.until((e) => e.id === sentinel.id)));
}

const kinds = (s: Stream) => s.events.filter((e) => !isSentinel(e)).map((e) => `${e.kind}:${'path' in e ? e.path : 'number' in e ? e.number : ''}`);

describe('events route — delivery rule', () => {
  it('a write, a lock and an approval in a folder reach the reader of the folder, not the other person', async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const alice = await open(base, 'alice', 's-alice');
    const bob = await open(base, 'bob', 's-bob');
    await focus(base, 'alice', 's-alice');
    await focus(base, 'bob', 's-bob');

    await emitAndSettle(
      bus,
      [fileChanged(FINANCE), lockAcquired(FINANCE), lockReleased(FINANCE), approval(FINANCE_REQUEST, FINANCE_REPO)],
      alice,
      bob,
    );

    expect(kinds(alice)).toEqual([
      `file-changed:${FINANCE}`,
      `lock-acquired:${FINANCE}`,
      `lock-released:${FINANCE}`,
      `approval-changed:${FINANCE_REPO}`,
    ]);
    expect(kinds(bob)).toEqual([]);
  });

  it("a document that could not be read is told to the reader of its folder, never to the other person — the notice quotes the parser", async () => {
    // The kind names a path on a workspace, so the structural rule judges it
    // as it judges a write: the same gate the file routes apply, and nothing
    // the rule has to be taught per kind.
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const alice = await open(base, 'alice', 's-alice');
    const bob = await open(base, 'bob', 's-bob');
    await focus(base, 'alice', 's-alice');
    await focus(base, 'bob', 's-bob');

    await emitAndSettle(bus, [documentUnreadable(FINANCE), documentUnreadable(PUBLIC)], alice, bob);

    expect(kinds(alice)).toEqual([`document-unreadable:${FINANCE}`, `document-unreadable:${PUBLIC}`]);
    expect(kinds(bob)).toEqual([`document-unreadable:${PUBLIC}`]);
    const toBob = bob.events.find((e) => e.kind === 'document-unreadable');
    expect(toBob).toMatchObject({ path: PUBLIC, reason: 'could not be parsed as a PDF (Invalid XRef stream header)' });
  });

  it('a person keeps every event for what they may read, unchanged and in order', async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const bob = await open(base, 'bob', 's-bob');
    await focus(base, 'bob', 's-bob');

    const sent = [fileChanged(PUBLIC), lockAcquired(PUBLIC), lockReleased(PUBLIC), approval(PUBLIC_REQUEST, PUBLIC_REPO)];
    await emitAndSettle(bus, sent, bob);

    expect(bob.events.filter((e) => !isSentinel(e))).toEqual(sent.map((p) => expect.objectContaining(p)));
  });

  it('a request the person may not see produces no change-request-opened for them; its author always hears of it', async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const alice = await open(base, 'alice', 's-alice');
    const bob = await open(base, 'bob', 's-bob');
    await focus(base, 'alice', 's-alice');
    await focus(base, 'bob', 's-bob');

    await emitAndSettle(bus, [opened(FINANCE_REQUEST), opened(PUBLIC_REQUEST), opened(BOBS_FINANCE_REQUEST)], alice, bob);

    // Alice reads `Finance/`: she sees all three.
    expect(kinds(alice)).toEqual([
      `change-request-opened:${FINANCE_REQUEST}`,
      `change-request-opened:${PUBLIC_REQUEST}`,
      `change-request-opened:${BOBS_FINANCE_REQUEST}`,
    ]);
    // Bob may not read `Finance/`: #7 is hidden from him, as the request tools
    // hide it; his own request into it is not.
    expect(kinds(bob)).toEqual([
      `change-request-opened:${PUBLIC_REQUEST}`,
      `change-request-opened:${BOBS_FINANCE_REQUEST}`,
    ]);
  });

  it('replay after a reconnect obeys the same rule', async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const before = bus.emit(SENTINEL);
    bus.emit(opened(FINANCE_REQUEST));
    bus.emit(approval(FINANCE_REQUEST, FINANCE_REPO));
    bus.emit(opened(PUBLIC_REQUEST));
    const last = bus.emit(approval(PUBLIC_REQUEST, PUBLIC_REPO));

    const alice = await open(base, 'alice', 's-alice', `${bus.mark}:${before.id}`);
    const bob = await open(base, 'bob', 's-bob', `${bus.mark}:${before.id}`);
    await Promise.all([alice, bob].map((s) => s.until((e) => e.id === last.id)));

    expect(kinds(alice)).toEqual([
      `change-request-opened:${FINANCE_REQUEST}`,
      `approval-changed:${FINANCE_REPO}`,
      `change-request-opened:${PUBLIC_REQUEST}`,
      `approval-changed:${PUBLIC_REPO}`,
    ]);
    // Neither the request Bob may not see nor its approval is replayed to him.
    expect(kinds(bob)).toEqual([`change-request-opened:${PUBLIC_REQUEST}`, `approval-changed:${PUBLIC_REPO}`]);
  });

  it('the focus list still decides which workspaces a session hears about', async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const alice = await open(base, 'alice', 's-alice');
    await focus(base, 'alice', 's-alice');

    bus.emit({ ...fileChanged(PUBLIC), workspaceId: 'elsewhere' } as VersionControlEventPayload);
    await emitAndSettle(bus, [], alice);

    expect(kinds(alice)).toEqual([]);
  });

  it('a grant shows on the next event, without a reconnect', async () => {
    const bus = new VersionControlEventBus();
    const access = fakeAccess();
    const base = listen(bus, access);
    const bob = await open(base, 'bob', 's-bob');
    await focus(base, 'bob', 's-bob');

    await emitAndSettle(bus, [fileChanged(FINANCE)], bob);
    access.grantBob();
    await emitAndSettle(bus, [fileChanged(FINANCE)], bob);

    expect(kinds(bob)).toEqual([`file-changed:${FINANCE}`]);
  });

  it('replay after a reconnect asks again: a revocation since the event was first delivered withholds it', async () => {
    const bus = new VersionControlEventBus();
    const access = fakeAccess();
    access.grantBob();
    const base = listen(bus, access);
    const bob = await open(base, 'bob', 's-bob');
    await focus(base, 'bob', 's-bob');
    const before = bus.emit(SENTINEL);
    // Kinds the focus list does not scope, so the replay reaches the rule. The
    // announcement is the control: Bob keeps it, so the replay did run.
    await emitAndSettle(
      bus,
      [approval(FINANCE_REQUEST, FINANCE_REPO), opened(PUBLIC_REQUEST)],
      bob,
    );
    expect(kinds(bob)).toEqual([
      `approval-changed:${FINANCE_REPO}`,
      `change-request-opened:${PUBLIC_REQUEST}`,
    ]);

    access.revokeBob();
    const again = await open(base, 'bob', 's-bob', `${bus.mark}:${before.id}`);
    await focus(base, 'bob', 's-bob');
    const last = bus.emit(SENTINEL);
    await again.until((e) => e.id === last.id);

    expect(kinds(again)).toEqual([`change-request-opened:${PUBLIC_REQUEST}`]);
  });

  it("keeps a session's stream in emission order when a later verdict settles first, live and on replay", async () => {
    const bus = new VersionControlEventBus();
    const base0 = fakeAccess();
    // The verdict on the Finance file takes a while; every other one is immediate.
    const access: EventAccess = {
      ...base0,
      readableAtTarget: (target, email, repoPaths) =>
        repoPaths.includes(FINANCE_REPO)
          ? new Promise((resolve) => setTimeout(() => resolve(base0.readableAtTarget(target, email, repoPaths)), 40))
          : base0.readableAtTarget(target, email, repoPaths),
    };
    const base = listen(bus, access);
    const alice = await open(base, 'alice', 's-alice');
    await focus(base, 'alice', 's-alice');
    const before = bus.emit(SENTINEL);

    // Kinds the focus list does not scope, so a replay from `before` carries them too.
    const sent = [approval(FINANCE_REQUEST, FINANCE_REPO), approval(PUBLIC_REQUEST, PUBLIC_REPO), opened(PUBLIC_REQUEST)];
    await emitAndSettle(bus, sent, alice);
    const expected = [
      `approval-changed:${FINANCE_REPO}`,
      `approval-changed:${PUBLIC_REPO}`,
      `change-request-opened:${PUBLIC_REQUEST}`,
    ];
    expect(kinds(alice)).toEqual(expected);

    // The replay queues the same verdicts, and the slow one still goes first.
    const again = await open(base, 'alice', 's-alice-again', `${bus.mark}:${before.id}`);
    await focus(base, 'alice', 's-alice-again');
    const last = bus.emit(SENTINEL);
    await again.until((e) => e.id === last.id);
    expect(kinds(again)).toEqual(expected);
  });

  it('a request check that fails withholds that approval and that announcement, and nothing after them', async () => {
    const bus = new VersionControlEventBus();
    const unreadable = () => Promise.reject(new Error('access tree unreadable'));
    const access: EventAccess = { ...fakeAccess(), readableAtTarget: unreadable, readableAtBase: unreadable };
    const base = listen(bus, access);
    // Bob: not the request's author, so only the failing check could have shown it to him.
    const bob = await open(base, 'bob', 's-bob');
    await focus(base, 'bob', 's-bob');

    await emitAndSettle(bus, [approval(PUBLIC_REQUEST, PUBLIC_REPO), fileChanged(PUBLIC), opened(PUBLIC_REQUEST)], bob);

    expect(kinds(bob)).toEqual([`file-changed:${PUBLIC}`]);
  });

  it('a lock whose path lacks the knowledge-base/ prefix is judged as the repository path it names', async () => {
    // The real access wiring over a fake access service: Bob may not read `Finance/`.
    const bus = new VersionControlEventBus();
    const access = createEventAccess({
      accessControl: {
        canRead: async (_ws, email, rel) => email !== USERS.bob!.email || !rel.startsWith('Finance/'),
        canReadBatch: async () => new Map(),
        canReadBatchAtRef: async () => null,
      },
      kbDirName: 'knowledge-base',
      getChangeRequest: async () => null,
      workspaces: { hasWorkspace: async () => true, anyWorkspaceId: async () => WS },
    });
    const base = listen(bus, access);
    const alice = await open(base, 'alice', 's-alice');
    const bob = await open(base, 'bob', 's-bob');
    await focus(base, 'alice', 's-alice');
    await focus(base, 'bob', 's-bob');

    // The lock route takes both spellings; so does a client opening a file by its KB-relative URL.
    await emitAndSettle(
      bus,
      [lockAcquired(FINANCE_REPO), lockReleased(FINANCE_REPO), lockAcquired(`./${FINANCE_REPO}`), lockAcquired('../Finance/Budget.md'), lockAcquired(PUBLIC_REPO)],
      alice,
      bob,
    );

    expect(kinds(alice)).toEqual([
      `lock-acquired:${FINANCE_REPO}`,
      `lock-released:${FINANCE_REPO}`,
      `lock-acquired:./${FINANCE_REPO}`,
      // A climb the normaliser refuses is withheld from everyone.
      `lock-acquired:${PUBLIC_REPO}`,
    ]);
    expect(kinds(bob)).toEqual([`lock-acquired:${PUBLIC_REPO}`]);
  });

  it("an agent's tool call reaches its own person through the route, nobody else — an admin included", async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const alice = await open(base, 'alice', 's-alice');
    const bob = await open(base, 'bob', 's-bob');
    const root = await open(base, 'root', 's-root');
    for (const [user, s] of [['alice', 's-alice'], ['bob', 's-bob'], ['root', 's-root']] as const) await focus(base, user, s);

    await emitAndSettle(
      bus,
      [{ kind: 'agent-tool-call', forUserId: 'alice', threadId: 't', tool: 'write_file', summary: `writing ${FINANCE}` }],
      alice,
      bob,
      root,
    );

    const toolCalls = (s: Stream) => s.events.filter((e) => e.kind === 'agent-tool-call');
    expect(toolCalls(alice)).toHaveLength(1);
    expect(toolCalls(root)).toEqual([]);
    expect(toolCalls(bob)).toEqual([]);
  });

  it('fans one event out to 100 sessions through the route, each getting what it may read', async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const sessions = await Promise.all(
      Array.from({ length: 100 }, async (_, i) => {
        const user = i % 2 ? 'bob' : 'alice';
        const stream = await open(base, user, `s-${i}`);
        await focus(base, user, `s-${i}`);
        return stream;
      }),
    );
    await emitAndSettle(bus, [], ...sessions); // every stream is live

    const samples: number[] = [];
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      await emitAndSettle(bus, [fileChanged(FINANCE)], ...sessions);
      samples.push(performance.now() - start);
    }
    // Measured and reported, not asserted: this times HTTP writes and the
    // test client's parsing as well as the check, and under a loaded suite
    // that is noise. The check's own 50 ms budget is pinned in `EventDelivery`
    // below, without a socket in the way.
    const { median, max } = spread(samples);
    console.log(`100-session fan-out through the route: median ${median.toFixed(2)} ms, max ${max.toFixed(2)} ms per event`);
    expect(sessions.filter((s) => s.events.some((e) => e.kind === 'file-changed'))).toHaveLength(50);
  });

  it("git-sync-failed carries git's words only to who may read the root and every conflicted file", async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const people = ['alice', 'bob', 'carol'] as const;
    const [alice, bob, carol] = await Promise.all(people.map((u) => open(base, u, `s-${u}`)));
    for (const u of people) await focus(base, u, `s-${u}`);

    // A sync conflict's reason quotes its files, as `syncConflictMessage` does;
    // `conflictedPaths` are KB-repo-relative.
    const reason = 'main is not in sync yet: Finance/Budget.md, Public/Notes.md changed both in Hexis and on the git host.';
    await emitAndSettle(
      bus,
      [{ kind: 'git-sync-failed', workspaceId: WS, branch: WS, reason, conflictedPaths: ['Finance/Budget.md', 'Public/Notes.md'] }],
      alice!,
      bob!,
      carol!,
    );

    const failure = (s: Stream) => s.events.find((e) => e.kind === 'git-sync-failed');
    expect(failure(alice!)).toMatchObject({ reason, conflictedPaths: ['Finance/Budget.md', 'Public/Notes.md'] });
    // Carol reads the root but not `Finance/`: the reason would name its file.
    expect(failure(carol!)).toEqual(
      expect.objectContaining({ workspaceId: WS, branch: WS, reason: REDACTED_REASON, conflictedPaths: ['Public/Notes.md'] }),
    );
    // Bob may not read the root: never git's words, and only the files he may read.
    expect(failure(bob!)).toEqual(
      expect.objectContaining({ workspaceId: WS, branch: WS, reason: REDACTED_REASON, conflictedPaths: ['Public/Notes.md'] }),
    );
  });

  it('git-sync-failed with no conflict keeps its sentence for a root reader and redacts it for the rest', async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const carol = await open(base, 'carol', 's-carol');
    const bob = await open(base, 'bob', 's-bob');
    await focus(base, 'carol', 's-carol');
    await focus(base, 'bob', 's-bob');

    await emitAndSettle(bus, [{ kind: 'git-sync-failed', workspaceId: WS, branch: WS, reason: 'The host refused the push.' }], carol, bob);

    expect(carol.events.find((e) => e.kind === 'git-sync-failed')).toMatchObject({ reason: 'The host refused the push.' });
    const forBob = bob.events.find((e) => e.kind === 'git-sync-failed');
    expect(forBob).toMatchObject({ reason: REDACTED_REASON });
    expect(forBob).not.toHaveProperty('conflictedPaths');
  });

  it("a refusal by the platform's access check tells every viewer the platform refused, naming the file only to a reader of it", async () => {
    const bus = new VersionControlEventBus();
    const base = listen(bus, fakeAccess());
    const people = ['alice', 'bob', 'carol'] as const;
    const [alice, bob, carol] = await Promise.all(people.map((u) => open(base, u, `s-${u}`)));
    for (const u of people) await focus(base, u, `s-${u}`);

    const named = `The platform's access check refused the push of "main": "Public/Notes.md" may be written by Admin; qa-b@example.com.`;
    const financeNamed = `The platform's access check refused the push of "main": "Finance/Budget.md" may be written by Admin; alice@example.com.`;
    await emitAndSettle(
      bus,
      [
        { kind: 'git-sync-failed', workspaceId: WS, branch: WS, reason: named, accessRefusal: { path: PUBLIC_REPO } },
        { kind: 'git-sync-failed', workspaceId: WS, branch: WS, reason: financeNamed, accessRefusal: { path: FINANCE_REPO } },
      ],
      alice!,
      bob!,
      carol!,
    );

    const failures = (s: Stream) => s.events.filter((e) => e.kind === 'git-sync-failed');
    // Bob may not read the root, the case of every user without a role (the
    // incident's users): the platform's sentence is no git output, so he is
    // told it whole for the file he may read, never "The last push did not land."
    const [bobPublic, bobFinance] = failures(bob!);
    expect(bobPublic).toMatchObject({ reason: named, accessRefusal: { path: PUBLIC_REPO } });
    // A file he may not read: still the platform's refusal, never the file or its writers.
    expect(bobFinance).toMatchObject({ reason: UNNAMED_PLATFORM_REFUSAL, accessRefusal: {} });
    expect(bobFinance).not.toHaveProperty('accessRefusal.path');
    expect(JSON.stringify(bobFinance)).not.toMatch(/Finance|alice@/);
    // Carol reads the root but not `Finance/`: the same.
    const [carolPublic, carolFinance] = failures(carol!);
    expect(carolPublic).toMatchObject({ reason: named });
    expect(carolFinance).toMatchObject({ reason: UNNAMED_PLATFORM_REFUSAL, accessRefusal: {} });
    expect(JSON.stringify(carolFinance)).not.toMatch(/Finance|alice@/);
    // Alice reads both.
    expect(failures(alice!).map((e) => (e as { reason: string }).reason)).toEqual([named, financeNamed]);
    for (const e of [...failures(alice!), ...failures(bob!), ...failures(carol!)]) {
      expect((e as { reason: string }).reason).not.toMatch(/repository host|did not land/i);
    }
  });
});

describe('EventDelivery', () => {
  const judge = (event: VersionControlEvent, viewer: EventViewer, access: EventAccess) => new EventDelivery(access).judge(event, viewer);
  const stamp = (p: VersionControlEventPayload, id = 1): VersionControlEvent => ({ id, ts: '2026-10-19T00:00:00.000Z', ...p }) as VersionControlEvent;
  const toolCall = stamp({ kind: 'agent-tool-call', forUserId: 'alice', threadId: 't', tool: 'write_file', summary: `writing ${FINANCE}` });

  it('agent-tool-call reaches the person whose agent made the call, nobody else', async () => {
    const access = fakeAccess();
    expect(await judge(toolCall, { userId: 'alice', email: USERS.alice!.email }, access)).toBe(toolCall);
    expect(await judge(toolCall, { userId: 'root', email: USERS.root!.email }, access)).toBeNull();
    expect(await judge(toolCall, { userId: 'bob', email: USERS.bob!.email }, access)).toBeNull();
  });

  it('withholds when a verdict cannot be reached', async () => {
    const failing: EventAccess = {
      ...fakeAccess(),
      mayReadPath: () => Promise.reject(new Error('access tree unreadable')),
      mayReadRepoPath: () => Promise.reject(new Error('access tree unreadable')),
    };
    const viewer = { userId: 'alice', email: USERS.alice!.email };
    expect(await judge(stamp(fileChanged(PUBLIC)), viewer, failing)).toBeNull();
    expect(
      await judge(stamp({ kind: 'git-sync-failed', workspaceId: WS, branch: WS, reason: 'git said' }), viewer, failing),
    ).toMatchObject({ reason: REDACTED_REASON });
  });

  it("a platform access refusal whose verdict cannot be reached is still the platform's, without its file", async () => {
    const failing: EventAccess = {
      ...fakeAccess(),
      readableAtBase: () => Promise.reject(new Error('access tree unreadable')),
    };
    const refusal = stamp({
      kind: 'git-sync-failed',
      workspaceId: WS,
      branch: WS,
      reason: `The platform's access check refused the push of "main": "Public/Notes.md" may be written by Admin.`,
      accessRefusal: { path: PUBLIC_REPO },
    });
    for (const viewer of [
      { userId: 'alice', email: USERS.alice!.email },
      // No email: nothing named, still the platform's sentence.
      { userId: 'x', email: undefined },
    ]) {
      const got = await judge(refusal, viewer, viewer.email ? failing : fakeAccess());
      expect(got).toMatchObject({ reason: UNNAMED_PLATFORM_REFUSAL, accessRefusal: {} });
      expect(got).not.toHaveProperty('accessRefusal.path');
    }
  });

  it('judges a platform access refusal at the published state of its branch', async () => {
    const asked: Array<{ base: string; paths: string[] }> = [];
    const access: EventAccess = {
      ...fakeAccess(),
      readableAtBase: async (base, _email, paths) => {
        asked.push({ base, paths });
        return new Set(paths);
      },
      // The workspace's checkout is never what decides it.
      mayReadRepoPath: () => Promise.reject(new Error('must not be asked')),
    };
    const refusal = stamp({
      kind: 'git-sync-failed',
      // Not the branch's name: a lookup made against the workspace instead
      // of the branch would show in `asked`.
      workspaceId: 'checkout-of-ali-x',
      branch: 'ali/x',
      reason: 'named',
      accessRefusal: { path: 'Docs/Prüfung.md' },
    });
    expect(await judge(refusal, { userId: 'bob', email: USERS.bob!.email }, access)).toBe(refusal);
    expect(asked).toEqual([{ base: 'ali/x', paths: ['Docs/Prüfung.md'] }]);
  });

  it('withholds a named thing from a session with no email', async () => {
    expect(await judge(stamp(fileChanged(PUBLIC)), { userId: 'x', email: undefined }, fakeAccess())).toBeNull();
  });

  it('delivers kinds that name nothing as they are', async () => {
    const merged = stamp({ kind: 'change-request-merged', number: FINANCE_REQUEST });
    expect(await judge(merged, { userId: 'bob', email: USERS.bob!.email }, fakeAccess())).toBe(merged);
  });

  it('judges a 100-session fan-out in under 50 ms per event', async () => {
    // A verdict that costs a real async hop each time, one person per session
    // so the per-person memo saves nothing: the worst case of the check.
    const base = fakeAccess();
    const access: EventAccess = {
      ...base,
      mayReadPath: (ws, email, path) => new Promise((r) => setImmediate(() => r(base.mayReadPath(ws, email, path)))),
    };
    const delivery = new EventDelivery(access);
    const viewers = Array.from({ length: 100 }, (_, i) => ({ userId: `u${i}`, email: i % 2 ? USERS.bob!.email : `u${i}@example.com` }));
    const samples: number[] = [];
    for (let id = 1; id <= 20; id++) {
      const event = stamp(fileChanged(id % 2 ? FINANCE : PUBLIC), id);
      const start = performance.now();
      const verdicts = await Promise.all(viewers.map((v) => delivery.judge(event, v)));
      samples.push(performance.now() - start);
      expect(verdicts.filter(Boolean)).toHaveLength(id % 2 ? 50 : 100);
    }
    const { median, max } = spread(samples);
    console.log(`100-session verdicts: median ${median.toFixed(2)} ms, max ${max.toFixed(2)} ms per event`);
    expect(median).toBeLessThan(50);
  });

  it('judges a 100-session fan-out of a new request in under 50 ms per event', async () => {
    // The request read and every batch verdict cost a real async hop.
    const base = fakeAccess();
    const hop = <T>(v: Promise<T>) => new Promise<T>((r) => setImmediate(() => r(v)));
    const access: EventAccess = {
      ...base,
      changeRequest: (n) => hop(base.changeRequest(n)),
      readableAtBase: (b, e, ps) => hop(base.readableAtBase(b, e, ps)),
    };
    const delivery = new EventDelivery(access);
    const viewers = Array.from({ length: 100 }, (_, i) => ({ userId: `u${i}`, email: i % 2 ? USERS.bob!.email : `u${i}@example.com` }));
    const samples: number[] = [];
    for (let id = 1; id <= 20; id++) {
      const event = stamp(opened(id % 2 ? FINANCE_REQUEST : PUBLIC_REQUEST), id);
      const start = performance.now();
      const verdicts = await Promise.all(viewers.map((v) => delivery.judge(event, v)));
      samples.push(performance.now() - start);
      expect(verdicts.filter(Boolean)).toHaveLength(id % 2 ? 50 : 100);
    }
    const { median, max } = spread(samples);
    console.log(`100-session request verdicts: median ${median.toFixed(2)} ms, max ${max.toFixed(2)} ms per event`);
    expect(median).toBeLessThan(50);
  });

  it('judges one person once per event, however many tabs they have', async () => {
    let calls = 0;
    const access: EventAccess = { ...fakeAccess(), mayReadPath: async () => (calls++, true) };
    const delivery = new EventDelivery(access);
    const event = stamp(fileChanged(PUBLIC));
    const viewer = { userId: 'alice', email: USERS.alice!.email };
    await Promise.all([delivery.judge(event, viewer), delivery.judge(event, viewer), delivery.judge(event, viewer)]);
    expect(calls).toBe(1);
    await delivery.judge(stamp(fileChanged(PUBLIC), 2), viewer);
    expect(calls).toBe(2);
  });

  it('never reuses a settled verdict: judging the same event again asks again', async () => {
    const access = fakeAccess();
    access.grantBob();
    const delivery = new EventDelivery(access);
    const event = stamp(fileChanged(FINANCE));
    const bob = { userId: 'bob', email: USERS.bob!.email };
    expect(await delivery.judge(event, bob)).toBe(event);
    access.revokeBob();
    expect(await delivery.judge(event, bob)).toBeNull();
  });
});

describe('createEventAccess', () => {
  const calls: string[] = [];
  const batches: string[] = [];
  const atRef: string[] = [];
  const requestReads: number[] = [];
  /** The branches the server holds a checkout of: `main` yes, `release` no. */
  const checkedOut = new Set([WS]);
  const access = createEventAccess({
    accessControl: {
      canRead: async (ws, email, rel) => (calls.push(`${ws}|${email}|${rel}`), !rel.startsWith('Finance/')),
      canReadBatch: async (ws, email, paths) => {
        batches.push(`${ws}|${email}|${paths.join(',')}`);
        return new Map(paths.map((p) => [p, !p.startsWith('Finance/')]));
      },
      canReadBatchAtRef: async (ws, ref, email, paths) => {
        atRef.push(`${ws}|${ref}|${email}|${paths.join(',')}`);
        if (ref === 'origin/gone') return null;
        return new Map(paths.map((p) => [p, !p.startsWith('Finance/')]));
      },
    },
    kbDirName: 'knowledge-base',
    getChangeRequest: async (number) => {
      requestReads.push(number);
      await new Promise((r) => setImmediate(r));
      return REQUESTS[number] ?? null;
    },
    workspaces: {
      hasWorkspace: async (workspaceId) => checkedOut.has(workspaceId),
      anyWorkspaceId: async () => WS,
    },
  });

  it('judges a path as the file routes do, after their normaliser: an unprefixed path is the repository path it names', async () => {
    calls.length = 0;
    expect(await access.mayReadPath(WS, 'a@x', FINANCE)).toBe(false);
    expect(await access.mayReadPath(WS, 'a@x', PUBLIC)).toBe(true);
    expect(await access.mayReadPath(WS, 'a@x', FINANCE_REPO)).toBe(false);
    expect(await access.mayReadPath(WS, 'a@x', `/knowledge-base/${FINANCE_REPO}`)).toBe(false);
    expect(await access.mayReadRepoPath(WS, 'a@x', '')).toBe(true);
    expect(calls).toEqual([
      `${WS}|a@x|${FINANCE_REPO}`,
      `${WS}|a@x|${PUBLIC_REPO}`,
      `${WS}|a@x|${FINANCE_REPO}`,
      `${WS}|a@x|${FINANCE_REPO}`,
      `${WS}|a@x|`,
    ]);
  });

  it('refuses a path the normaliser refuses, rather than calling it outside the knowledge base', async () => {
    await expect(access.mayReadPath(WS, 'a@x', '../Finance/Budget.md')).rejects.toThrow();
    await expect(access.mayReadPath(WS, 'a@x', '/etc/passwd')).rejects.toThrow();
  });

  it("judges paths at a target from the target branch's own checkout when the server holds one — one batch, no git", async () => {
    batches.length = 0;
    atRef.length = 0;
    expect(await access.readableAtTarget('main', 'a@x', [PUBLIC_REPO, FINANCE_REPO, PUBLIC_REPO])).toEqual(new Set([PUBLIC_REPO]));
    expect(batches).toEqual([`${WS}|a@x|${PUBLIC_REPO},${FINANCE_REPO}`]);
    expect(atRef).toEqual([]);
  });

  it('falls back to the published ref, in any clone, for a target with no checkout — and grants nothing on a ref that does not resolve', async () => {
    batches.length = 0;
    atRef.length = 0;
    expect(await access.readableAtTarget('release', 'a@x', [PUBLIC_REPO, FINANCE_REPO])).toEqual(new Set([PUBLIC_REPO]));
    expect(await access.readableAtTarget('gone', 'a@x', [PUBLIC_REPO])).toEqual(new Set());
    expect(await access.readableAtTarget('release', 'a@x', [])).toEqual(new Set());
    expect(batches).toEqual([]);
    expect(atRef).toEqual([`${WS}|origin/release|a@x|${PUBLIC_REPO},${FINANCE_REPO}`, `${WS}|origin/gone|a@x|${PUBLIC_REPO}`]);
  });

  it("judges a request's files at its published base, as the request tools do — even when the server holds a checkout of it", async () => {
    batches.length = 0;
    atRef.length = 0;
    expect(await access.readableAtBase('main', 'a@x', [PUBLIC_REPO, FINANCE_REPO, PUBLIC_REPO])).toEqual(new Set([PUBLIC_REPO]));
    expect(await access.readableAtBase('gone', 'a@x', [PUBLIC_REPO])).toEqual(new Set());
    expect(batches).toEqual([]);
    expect(atRef).toEqual([`${WS}|origin/main|a@x|${PUBLIC_REPO},${FINANCE_REPO}`, `${WS}|origin/gone|a@x|${PUBLIC_REPO}`]);
  });

  it("reads a request once for one event's whole fan-out, and again for the next", async () => {
    requestReads.length = 0;
    const delivery = new EventDelivery(access);
    const event = { id: 1, ts: '2026-10-21T00:00:00.000Z', ...opened(FINANCE_REQUEST) } as VersionControlEvent;
    const viewers = Array.from({ length: 100 }, (_, i) => ({ userId: `u${i}`, email: `u${i}@example.com` }));
    // Nobody here reads `Finance/` and nobody wrote #7: hidden from all of them.
    expect((await Promise.all(viewers.map((v) => delivery.judge(event, v)))).filter(Boolean)).toHaveLength(0);
    expect(requestReads).toEqual([FINANCE_REQUEST]);
    // Its author sees it, and that is a fresh read: a settled one is never reused.
    expect(await delivery.judge({ ...event, id: 2 }, { userId: 'alice', email: USERS.alice!.email })).not.toBeNull();
    expect(requestReads).toEqual([FINANCE_REQUEST, FINANCE_REQUEST]);
  });

  it('hides a request that cannot be found, and a move whose old name is closed', async () => {
    const moved = createEventAccess({
      accessControl: {
        canRead: async () => true,
        canReadBatch: async () => new Map(),
        canReadBatchAtRef: async (_ws, _ref, _email, paths) => new Map(paths.map((p) => [p, !p.startsWith('Finance/')])),
      },
      kbDirName: 'knowledge-base',
      getChangeRequest: async (number) =>
        number === 1
          ? { base: 'main', authorId: hashEmail('alice@example.com'), touchedNodeFiles: [{ path: PUBLIC_REPO, previousPath: FINANCE_REPO }] }
          : number === 3
            ? { base: 'main', authorId: hashEmail('alice@example.com'), touchedNodeFiles: [{ path: PUBLIC_REPO }] }
            : null,
      workspaces: { hasWorkspace: async () => true, anyWorkspaceId: async () => WS },
    });
    const delivery = new EventDelivery(moved);
    const bob = { userId: 'bob', email: USERS.bob!.email };
    const stampOpened = (n: number) => ({ id: n, ts: '2026-10-21T00:00:00.000Z', ...opened(n) }) as VersionControlEvent;
    expect(await delivery.judge(stampOpened(1), bob)).toBeNull();
    expect(await delivery.judge(stampOpened(2), bob)).toBeNull();
    // The control: the same file, not moved, is readable at the base and shows the request.
    expect(await delivery.judge(stampOpened(3), bob)).not.toBeNull();
  });
});

function spread(samples: number[]): { median: number; max: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)]!, max: sorted[sorted.length - 1]! };
}
