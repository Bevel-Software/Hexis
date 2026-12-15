import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEventsRoutes, VersionControlEventBus, type IEventDelivery } from '../index.js';
import { MemorySignalHub } from '../../../__tests__/memory-signal-hub.js';
import { compressApiJson } from '../../../core/response-compression.js';
import { MemorySharedState } from '../../../state-memory/index.js';
import type { ISharedState } from '../../../contracts/state/index.js';

/**
 * THE BROWSER'S EVENT STREAM, WITH SEVERAL SERVER-WORKERS.
 *
 * A browser holds one long-lived stream (`GET /events`) and sends its focus
 * (which workspace it is looking at) as separate requests. With one process
 * both met the same table of sessions. With several, the stream is held by
 * the worker that accepted it and every other request may land on any other:
 * what the workers must agree on about a session is a record they all read.
 *
 * Two workers here are two routers, each with its own event bus, on one hub
 * and one shared store. Everything is asked over HTTP and read off the
 * stream, as a browser does.
 */

const pass: IEventDelivery = { judge: async (event) => event };

interface Frame {
  id: string;
  data: { kind: string; [key: string]: unknown };
}

const servers: http.Server[] = [];
const streams: Array<{ close(): void }> = [];

afterEach(async () => {
  // Also when a test failed: a spy left on would silence the next test's warnings.
  vi.restoreAllMocks();
  for (const stream of streams.splice(0)) stream.close();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

/**
 * The store the workers share, with what a test needs to place a failure or a
 * delay inside one call of it: `before` runs as each call of a store method is
 * made, and may wait or throw.
 */
function deployment(before: (method: string, n: number) => void | Promise<void> = () => undefined) {
  const hub = new MemorySignalHub();
  const real = new MemorySharedState();
  const calls = new Map<string, number>();
  const shared: ISharedState = {
    counter: (declaration) => real.counter(declaration),
    sweepExpired: () => real.sweepExpired(),
    store: (declaration) => {
      const store = real.store(declaration);
      return new Proxy(store, {
        get: (target, property) => {
          const value = target[property as keyof typeof target] as unknown;
          if (typeof value !== 'function') return value;
          return async (...args: unknown[]) => {
            const n = (calls.get(String(property)) ?? 0) + 1;
            calls.set(String(property), n);
            await before(String(property), n);
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    },
  };
  /** `cutOff`: this worker hears nothing of the others, on a hub of its own, until that hub says it may have missed something. */
  const worker = (name: string, cutOff?: MemorySignalHub) => {
    const signal = (cutOff ?? hub).join(name);
    const bus = new VersionControlEventBus(signal);
    const app = express();
    // Who is asking, as the session cookie would say it.
    const auth: express.RequestHandler = (req, _res, next) => {
      req.userId = String(req.headers['x-user'] ?? '');
      req.userEmail = `${req.userId}@example.com`;
      next();
    };
    app.use('/api', compressApiJson, createEventsRoutes(bus, auth, pass, { signal, shared }));
    const server = app.listen(0);
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { bus, base };
  };
  return { a: worker('a'), b: worker('b'), hub, worker };
}

/** Open the stream as a browser's EventSource does, and collect what arrives. */
function openStream(base: string, session: string, user: string, lastEventId?: string) {
  const frames: Frame[] = [];
  let ended = false;
  let buffered = '';
  const opened = new Promise<http.IncomingHttpHeaders>((resolve, reject) => {
    const req = http.get(
      `${base}/api/events?session=${encodeURIComponent(session)}`,
      { headers: { 'x-user': user, 'accept-encoding': 'gzip', ...(lastEventId ? { 'last-event-id': lastEventId } : {}) } },
      (res) => {
        resolve(res.headers);
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffered += chunk;
          for (;;) {
            const end = buffered.indexOf('\n\n');
            if (end === -1) break;
            const frame = buffered.slice(0, end);
            buffered = buffered.slice(end + 2);
            const id = /^id: (.*)$/m.exec(frame)?.[1];
            const data = /^data: (.*)$/m.exec(frame)?.[1];
            if (id !== undefined && data !== undefined) frames.push({ id, data: JSON.parse(data) as Frame['data'] });
          }
        });
        res.on('end', () => (ended = true));
        res.on('close', () => (ended = true));
        res.on('error', () => (ended = true));
      },
    );
    req.on('error', (err) => {
      ended = true;
      reject(err);
    });
    streams.push({ close: () => req.destroy() });
  });
  return { frames, opened, ended: () => ended, kinds: () => frames.map((f) => f.data.kind) };
}

const focus = (base: string, session: string, user: string, workspaceId: string) =>
  fetch(`${base}/api/events/${encodeURIComponent(session)}/focus`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user': user },
    body: JSON.stringify({ workspaceId }),
  });

async function until(what: () => boolean, why: string, ms = 3000): Promise<void> {
  const startedAt = Date.now();
  while (!what()) {
    if (Date.now() - startedAt > ms) throw new Error(why);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const aMoment = () => new Promise<void>((resolve) => setTimeout(resolve, 80));

describe('the event stream, with several server-workers', () => {
  it('a focus sent to one worker reaches the stream another worker holds', async () => {
    const { a, b } = deployment();
    const stream = openStream(a.base, 's1', 'alice');
    await stream.opened;
    await until(() => a.bus.size() === 1, 'the stream was never registered');

    // Not looking at this workspace yet: its events are not this stream's.
    a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
    await aMoment();
    expect(stream.kinds()).toEqual([]);

    // The focus request lands on the OTHER worker.
    const answered = await focus(b.base, 's1', 'alice', 'w1');
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ status: 'ok', focusedWorkspaceId: 'w1' });

    await until(() => {
      a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
      return stream.frames.length > 0;
    }, 'the worker holding the stream never learned the focus');
    expect(stream.frames[0]!.data).toMatchObject({ kind: 'fs-tree-changed', workspaceId: 'w1' });
  });

  it('streams events without compression even when the client accepts gzip', async () => {
    const { a, b } = deployment();
    const stream = openStream(a.base, 's1', 'alice');
    const headers = await stream.opened;
    expect(headers['content-type']).toBe('text/event-stream');
    expect(headers['content-encoding']).toBeUndefined();
    await until(() => a.bus.size() === 1, 'the stream was never registered');
    expect((await focus(a.base, 's1', 'alice', 'w1')).status).toBe(200);

    b.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
    await until(() => stream.frames.length > 0, 'an event raised on the other worker never reached the stream');
    expect(stream.ended()).toBe(false);
    expect(stream.frames[0]!.data).toMatchObject({ kind: 'fs-tree-changed', workspaceId: 'w1' });
    // Numbered by the worker that WROTE it: the id a browser sends back is this worker's.
    expect(stream.frames[0]!.id.startsWith(`${a.bus.mark}:`)).toBe(true);
  });

  /**
   * Setting the focus of somebody else's session would mirror their events
   * into one's own connection, so it is refused. And refused in the same
   * words as for a session that does not exist: a different answer would
   * tell whoever holds a session id that its owner is connected.
   */
  it('refuses a session that is another user’s exactly as it refuses one that does not exist, on either worker', async () => {
    const { a, b } = deployment();
    const stream = openStream(a.base, 's1', 'alice');
    await stream.opened;
    await until(() => a.bus.size() === 1, 'the stream was never registered');

    const answers = [];
    for (const base of [a.base, b.base]) {
      for (const session of ['s1', 'no-such-session']) {
        const refused = await focus(base, session, 'mallory', 'w1');
        answers.push({ status: refused.status, body: await refused.json() });
      }
    }
    // (Nor by how long the refusal takes: both are found by the same one
    // read of the session's record, on whichever worker is asked.)
    expect(answers).toEqual(Array(4).fill({ status: 404, body: { error: 'Session not found' } }));

    // And nothing was set: the stream is still looking at nothing.
    a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
    await aMoment();
    expect(stream.kinds()).toEqual([]);
    // Its owner is still answered.
    expect((await focus(b.base, 's1', 'alice', 'w1')).status).toBe(200);
  });

  /**
   * A browser that reconnects (a refresh, a network blip) may reach another
   * worker with the session id it had. Two streams for one session would
   * write every event twice; the old one is ended by the worker that holds it.
   */
  it('a stream reopened on another worker ends the one the first worker held', async () => {
    const { a, b } = deployment();
    const first = openStream(a.base, 's1', 'alice');
    await first.opened;
    await until(() => a.bus.size() === 1, 'the first stream was never registered');

    const second = openStream(b.base, 's1', 'alice');
    await second.opened;
    await until(() => first.ended(), 'the first stream was left open beside the second');
    await until(() => a.bus.size() === 0 && b.bus.size() === 1, 'the old subscription was left behind');

    // The new stream is the session now: a focus sent to the worker that
    // held the old one reaches it, and events arrive once.
    expect((await focus(a.base, 's1', 'alice', 'w1')).status).toBe(200);
    await until(() => {
      a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
      return second.frames.length > 0;
    }, 'the reopened stream never received an event');
    expect(first.kinds()).toEqual([]);
  });

  /**
   * A browser that retries quickly can have two streams for one session id
   * accepted at the same moment, by two workers. Told to each other as "a
   * stream opened", each took its own for the old one, both were ended, and
   * the browser was left with none. Each opening is written to the session's
   * record, the database takes one of the two writes last, and both workers
   * read the same answer to which stream stays.
   */
  it('two streams opened at once for one session on two workers leave exactly one', async () => {
    for (let round = 0; round < 5; round++) {
      const { a, b, hub } = deployment();
      const session = `same-${round}`;
      const onA = openStream(a.base, session, 'alice');
      const onB = openStream(b.base, session, 'alice');
      await Promise.all([onA.opened, onB.opened]);
      await until(() => onA.ended() || onB.ended(), 'both streams were left open for one session');
      await hub.settled();
      await aMoment();
      // One was ended as the older; the other is the session.
      expect([onA.ended(), onB.ended()].filter(Boolean)).toHaveLength(1);
      expect(a.bus.size() + b.bus.size()).toBe(1);
    }
  });

  /**
   * Two openings of one session on the SAME worker. Which stays is what the
   * record says: the one written last. Their writes could be answered in the
   * other order than they were written, and registered in that order the
   * stream the record names would be ended as "the older one here", and the
   * other then ended by the record: both gone. That is left so on purpose
   * (the browser's EventSource opens again by itself); what must never
   * happen is two streams for one session.
   */
  it('two streams opened at once for one session on one worker never leave two', async () => {
    let releaseFirst: (() => void) | undefined;
    // The first opening's write is held; nothing else is.
    const { a, hub } = deployment(async (method, n) => {
      if (method === 'set' && n === 1) await new Promise<void>((resolve) => (releaseFirst = resolve));
    });
    const first = openStream(a.base, 's1', 'alice');
    await until(() => releaseFirst !== undefined, 'the first opening never reached its write');
    const second = openStream(a.base, 's1', 'alice');
    await aMoment();
    releaseFirst!();
    await Promise.all([first.opened, second.opened]);
    await until(() => first.ended() || second.ended(), 'both streams were left open for one session');
    await hub.settled();
    await aMoment();
    // One or none: where both are ended, the browser opens the stream again.
    expect(a.bus.size()).toBeLessThanOrEqual(1);
  });

  /**
   * The session's record is written when a stream is opened and when a focus
   * is set, and read to learn whether a session is the caller's. Each of
   * those can fail (the database is away): the caller is told to try again,
   * and nothing is left half done.
   */
  describe('when the session record cannot be read or written', () => {
    it('an opening that cannot be written is answered 503, and no stream is held', async () => {
      const { a } = deployment((method) => {
        if (method === 'set') throw new Error('connection refused');
      });
      const answered = await fetch(`${a.base}/api/events?session=s1`, { headers: { 'x-user': 'alice' } });
      expect(answered.status).toBe(503);
      expect(a.bus.size()).toBe(0);
    });

    it('a focus whose session cannot be read is answered 503, and one that cannot be written is answered 503 and not set', async () => {
      let fail: string | null = null;
      const { a } = deployment((method) => {
        if (method === fail) throw new Error('connection refused');
      });
      const stream = openStream(a.base, 's1', 'alice');
      await stream.opened;
      await until(() => a.bus.size() === 1, 'the stream was never registered');
      fail = 'get';
      expect((await focus(a.base, 's1', 'alice', 'w1')).status).toBe(503);
      fail = 'update';
      expect((await focus(a.base, 's1', 'alice', 'w1')).status).toBe(503);
      fail = null;
      a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
      await aMoment();
      expect(stream.kinds()).toEqual([]);
      // And once the database is back the same request sets it.
      expect((await focus(a.base, 's1', 'alice', 'w1')).status).toBe(200);
      a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
      await until(() => stream.frames.length === 1, 'the focus was not set after the database came back');
    });

    it('a focus that was written is answered 200 though this worker\'s own read of it failed, and is in effect after the catch-up', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      // Which read of the record fails: counted from when the test says so.
      let readsLeftBeforeFailing = Infinity;
      let failing = false;
      const { a, hub } = deployment((method) => {
        if (method !== 'get') return;
        if (failing) throw new Error('connection refused');
        if (--readsLeftBeforeFailing === 0) failing = true;
      });
      const stream = openStream(a.base, 's1', 'alice');
      await stream.opened;
      await until(() => a.bus.size() === 1, 'the stream was never registered');
      await hub.settled();
      // The read that asks whether the session is the caller's succeeds; every read after it fails.
      readsLeftBeforeFailing = 1;
      expect((await focus(a.base, 's1', 'alice', 'w1')).status).toBe(200);
      // Written, and not in effect on this worker yet: its read of the record failed.
      a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
      await aMoment();
      expect(stream.kinds()).toEqual([]);
      // The database is back, and the catch-up comes round.
      failing = false;
      readsLeftBeforeFailing = Infinity;
      hub.retryFollowed();
      await hub.settled();
      a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
      await until(() => stream.frames.length === 1, 'the focus that was written is not in effect after the catch-up');
    });
  });

  /**
   * A browser sets its focus as it navigates, and each setting may be
   * accepted by another worker. The focus is written to the session's
   * record, so the last setting written is the focus for every worker; a
   * telling of an earlier one that arrives late starts a read, which finds
   * the record as it is.
   */
  it('a telling of a focus that arrives late, or again, does not put an older focus back', async () => {
    const { a, b, hub } = deployment();
    const stream = openStream(a.base, 's1', 'alice');
    await stream.opened;
    await until(() => a.bus.size() === 1, 'the stream was never registered');
    expect((await focus(b.base, 's1', 'alice', 'w1')).status).toBe(200);
    expect((await focus(b.base, 's1', 'alice', 'w2')).status).toBe(200);
    await hub.settled();
    // What was told for the first setting, arriving now; and again.
    const late = hub.join('late');
    late.publish({ name: 'event-session-changed' }, { session: 'alice/s1' });
    late.publish({ name: 'event-session-changed' }, { session: 'alice/s1' });
    await hub.settled();
    // One event for each workspace, the old one first: only the one the stream is on arrives.
    a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
    a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w2', branch: 'draft' });
    await until(() => stream.frames.length > 0, 'the stream stopped hearing the workspace it is on');
    await aMoment();
    expect(stream.frames.map((f) => f.data.workspaceId)).toEqual(['w2']);
  });

  /** A worker that missed the telling of a focus reads the record when it learns it may have missed something. */
  it('a focus whose telling was missed is in effect once the worker holding the stream catches up', async () => {
    const { b, hub, worker } = deployment();
    // This worker's connection to the others is down: it shares the store and hears nothing.
    const itsOwn = new MemorySignalHub();
    const cut = worker('cut-off', itsOwn);
    const stream = openStream(cut.base, 's1', 'alice');
    await stream.opened;
    await until(() => cut.bus.size() === 1, 'the stream was never registered');
    // The focus is set through another worker: written, and told to nobody who hears.
    expect((await focus(b.base, 's1', 'alice', 'w1')).status).toBe(200);
    await hub.settled();
    await itsOwn.settled();
    cut.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
    await aMoment();
    expect(stream.kinds()).toEqual([]);
    // Its connection is back.
    itsOwn.gapAll();
    await itsOwn.settled();
    cut.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
    // (The stream is also told to refetch, as every stream is after a gap.)
    await until(
      () => stream.frames.some((frame) => frame.data.workspaceId === 'w1'),
      'the worker holding the stream never caught up with the focus',
    );
  });

  /**
   * `Last-Event-ID` is a number in ONE worker's count. Brought to another
   * worker it means nothing there, and replaying "everything after it" would
   * skip or repeat events. That worker says so, and the browser refetches.
   */
  it('a reconnect that lands on another worker is told to refetch, and one that lands on the same worker is replayed', async () => {
    const { a, b } = deployment();
    const first = openStream(a.base, 's1', 'alice');
    await first.opened;
    await until(() => a.bus.size() === 1, 'the stream was never registered');
    expect((await focus(a.base, 's1', 'alice', 'w1')).status).toBe(200);
    a.bus.emit({ kind: 'fs-tree-changed', workspaceId: 'w1', branch: 'draft' });
    await until(() => first.frames.length === 1, 'the first event never arrived');
    const lastSeen = first.frames[0]!.id;

    // Missed while away, on the worker that numbered what it saw. An event
    // for everyone, so that whether a reconnecting stream gets it does not
    // rest on a focus that stream has not sent yet.
    a.bus.emit({ kind: 'change-request-merged', number: 7 });

    // The other worker: the id is not its own.
    const elsewhere = openStream(b.base, 's2', 'alice', lastSeen);
    await elsewhere.opened;
    await until(() => elsewhere.frames.length > 0, 'a reconnect on another worker was told nothing');
    expect(elsewhere.frames[0]!.data).toMatchObject({ kind: 'resync' });
    expect(String(elsewhere.frames[0]!.data.reason)).toContain('another server process');

    // The same worker: the id is its own, and what came after it is replayed.
    const back = openStream(a.base, 's3', 'alice', lastSeen);
    await back.opened;
    await until(() => back.frames.length > 0, 'what was missed was not replayed');
    await aMoment();
    // Exactly what came after the id it brought: not the event it had seen, and no refetch.
    expect(back.frames.map((f) => f.data)).toEqual([expect.objectContaining({ kind: 'change-request-merged', number: 7 })]);
  });
});
