/**
 * SSE event-bus HTTP surface.
 *
 *   GET  /api/events?session=<sessionId>     — open the long-lived SSE stream
 *   POST /api/events/:sessionId/focus        — update which workspace this
 *                                              session cares about (changes
 *                                              over the connection's lifetime
 *                                              as the user / agent switches
 *                                              branches)
 *
 * **Why a per-tab session id, not per-workspace** — the connection must
 * survive a workspace re-focus (when the user navigates between branches
 * the URL changes and the workspace bootstrap rebinds `workspaceId`, but
 * the EventSource stays open). So scope = `(userId, sessionId)`; the
 * "what workspace events do I want" state is mutable and lives in the
 * focus endpoint above.
 *
 * **Auth** — the SSE route can't read `Authorization: Bearer …` (the
 * browser's EventSource API can't set headers), so the auth middleware
 * also accepts the JWT from the `bevel_token` cookie set at login. The
 * focus POST goes through the regular auth middleware too, and verifies
 * that the cookie-authed user matches the session's owner.
 *
 * **Reconnect** — the browser's EventSource auto-reconnects on close
 * (~3 s backoff). On reconnect it sends `Last-Event-ID: <n>` and the
 * route replays anything still in the bus's ring buffer; if the buffer
 * has evicted past `n`, the route emits `{ kind: 'resync' }` so the
 * client refetches state from scratch.
 *
 * **Who receives what** — the bus picks the sessions that HEAR about an
 * event (focus for workspace events, owner for user events); before writing
 * it, the route asks the delivery rule (`IEventDelivery`) whether this
 * session's person may have it, and in what form (`events-delivery.ts`). Live fan-out and replay go
 * through the same rule, and through one ordered queue per session, so a
 * slow verdict never reorders a session's stream.
 *
 * **Heartbeat** — every 25 s the route writes an SSE comment (`:\n\n`).
 * Keeps proxies (nginx, Coolify's Traefik, Cloudflare) from killing the
 * connection as idle. Cheap (~15 bytes), eliminates a whole class of bug.
 */

import type { Response } from 'express';
import { logger } from '../../shared/logging.js';

const log = logger('events');
import express from 'express';
import { type VersionControlEvent } from '@bevel-software/platform-shared';
import type { VersionControlEventBus } from './event-bus.js';
import type { IEventDelivery } from './events-delivery.js';
import type { AskTopic, ISignal, SignalTopic } from '../../contracts/state/index.js';

/**
 * Which of two streams opened for one session id is the later: by the moment
 * it was opened, then by the worker that accepted it. Plain data, told with
 * the opening, so every worker orders two openings the same way.
 */
interface Opening {
  at: number;
  by: string;
}
const laterThan = (a: Opening, b: Opening): boolean => a.at > b.at || (a.at === b.at && a.by > b.by);
/** A stream opened for a session id: whichever server-worker holds an OLDER stream for it ends that one. */
const SESSION_OPENED: SignalTopic<{ sessionId: string; opening: Opening }> = { name: 'event-session-opened' };
/**
 * A session's focus was set through a worker that may not hold its stream.
 * `set` says when and through which worker, ordered as openings are: two
 * settings of one session's focus, accepted by two workers, reach the worker
 * holding the stream in either order, and the later one must be the one that
 * stays.
 */
const SESSION_FOCUS: SignalTopic<{ sessionId: string; userId: string; focus: string[]; set: Opening }> = {
  name: 'event-session-focus',
};
/** Whoever holds this user's stream for the session says so. Nobody answers for a session that is another user's. */
const SESSION_HELD: AskTopic<{ sessionId: string; userId: string }, { held: true }> = { name: 'event-session-held' };
/** How long the holder of a session is asked for: it answers at once, and nobody answers for a session that is gone. */
const SESSION_HELD_ASK_MS = 500;
import '../auth/index.js'; // Express Request augmentation

/** Interval between SSE keep-alive comments (ms). 25 s sits comfortably under
 * the typical 30–100 s proxy idle timeout. */
const HEARTBEAT_INTERVAL_MS = 25_000;

/**
 * Ceiling on how many workspaces one session may watch. The list is walked on
 * every workspace-scoped event for every session, so it is a fan-out cost, and
 * a client bug that appends without ever releasing would otherwise grow it
 * without bound. Real pages want two: the branch in the address bar, and the
 * default branch a skill page reads from.
 */
const MAX_WATCHED_WORKSPACES = 8;

/**
 * Per-session bookkeeping the route owns. The bus's `Subscriber` holds a
 * `getFocusedWorkspaceIds()` getter pointing at `session.focusedWorkspaceIds`,
 * so the focus POST mutates this object and the next event fan-out picks
 * up the new value with no re-subscribe.
 */
interface ActiveSession {
  sessionId: string;
  userId: string;
  /**
   * Every workspace this session wants events for, primary first.
   *
   * A LIST, not one id, because "the workspace the user is looking at" and
   * "the workspaces the open page reads from" are different questions. The
   * skill page is the case that forced it: it renders the DEFAULT branch's
   * tree whatever branch is checked out, so a reader standing on their own
   * suggestion branch got no `file-changed` for the images on screen and kept
   * showing a screenshot a teammate had already replaced.
   *
   * The client declares the list, and may name any workspace in it: this is
   * a delivery filter, not an access check. The access check is the
   * delivery rule (`IEventDelivery`) every event passes on its way to the session.
   */
  focusedWorkspaceIds: string[];
  /** When this stream was opened and by which worker: what orders it against another opened for the same id. */
  opening: Opening;
  /** The setting the focus is from, when it has been set: a setting that is not later than it changes nothing. */
  focusSet: Opening | null;
  /** Set when the SSE connection closes. Used by the focus POST so a
   *  request that arrives after the connection drops 404s cleanly. */
  closed: boolean;
  /** Tail of this session's writes: each event waits for its verdict, in arrival order. */
  queue: Promise<void>;
  /** The Express response stream backing this session. Stored so a
   *  same-id reconnect can `end()` the old response and close its TCP
   *  socket immediately, rather than leaving a dangling connection that
   *  silently accumulates server-side resources. */
  res: Response;
  /** Tear down bus subscription + heartbeat. Stored on the session so a
   *  same-id reconnect can run cleanup directly rather than relying on
   *  the old `res.on('close')` path (which short-circuits if we mark the
   *  session closed before the OS-level close event fires). */
  cleanup: () => void;
}

export function createEventsRoutes(
  bus: VersionControlEventBus,
  authMiddleware: express.RequestHandler,
  delivery: IEventDelivery,
  /**
   * The deployment's signal. A session's stream is held by the server-worker
   * that accepted it, and the request that sets its focus may land on any
   * other: with the signal that request reaches the worker holding the
   * stream. Absent (a harness, one worker), a focus is set where it lands.
   */
  signal?: ISignal,
): express.Router {
  const router = express.Router();

  /**
   * The sessions whose streams THIS server-worker holds. The same map
   * services the SSE open (creates the entry) and the focus POST (mutates
   * `focusedWorkspaceIds`). Entries clear when the SSE connection closes.
   * They are the response streams themselves, which cannot live anywhere but
   * the worker holding the sockets; the other workers reach them through the
   * signal below.
   */
  const sessions = new Map<string, ActiveSession>();

  /**
   * End this worker's stream for `sessionId`, if it holds one: a newer stream
   * for the same id has opened, here or on another worker. Two streams for
   * one session id would double-fire every event to that browser, and the
   * old response would linger in keep-alive until the network timed it out.
   */
  const supersede = (sessionId: string): void => {
    const existing = sessions.get(sessionId);
    if (!existing || existing.closed) return;
    // Tear down the bus subscription + heartbeat FIRST, then mark closed,
    // then end the response. Order matters: marking `closed` before cleanup
    // would make the OS-close handler's own cleanup short-circuit (it
    // returns early on `closed`), leaking the subscriber + heartbeat for
    // this session id forever.
    try {
      existing.cleanup();
    } catch (err) {
      log.warn(`supersede cleanup threw for session=${sessionId}:`, { err });
    }
    existing.closed = true;
    try {
      if (!existing.res.writableEnded) existing.res.end();
    } catch (err) {
      log.warn(`failed to end superseded SSE response for session=${sessionId}:`, { err });
    }
  };

  /** Set the focus of this worker's stream for `sessionId`, when it holds one of that user's. */
  const applyFocus = (sessionId: string, userId: string, next: string[], set: Opening): void => {
    const session = sessions.get(sessionId);
    if (!session || session.closed || session.userId !== userId) return;
    // An older setting that arrives after a newer one (it came through
    // another worker, and took longer on its way) must not put the old focus
    // back: the browser has moved on, and would hear the wrong workspace's
    // events until it next navigated.
    if (session.focusSet && !laterThan(set, session.focusSet)) return;
    session.focusSet = set;
    const previous = session.focusedWorkspaceIds;
    session.focusedWorkspaceIds = next;
    log.info(`FOCUS session=${sessionId} user=${userId} ${previous.join(',') || '(none)'} → ${next.join(',')}`);
  };

  // A stream opened on another worker under an id this one holds: the OLDER
  // of the two is ended. Two opened at once on two workers each hear of the
  // other; without an order both would take theirs for the old one, and the
  // browser would be left with no stream at all. Ordered, exactly one worker
  // finds its own to be the older.
  signal?.on(SESSION_OPENED, 'every-worker', ({ sessionId, opening }, origin) => {
    if (origin.local) return;
    const mine = sessions.get(sessionId);
    if (mine && !mine.closed && laterThan(mine.opening, opening)) return;
    supersede(sessionId);
  });
  /** The moment of this worker's last opening: each is later than the one before it. */
  let lastOpenedAt = 0;
  // A focus set through another worker, for a stream this one may hold.
  signal?.on(SESSION_FOCUS, 'every-worker', ({ sessionId, userId, focus, set }, origin) => {
    if (!origin.local) applyFocus(sessionId, userId, focus, set);
  });
  /** The moment of this worker's last setting of a focus: each is later than the one before it. */
  let lastFocusSetAt = 0;
  // "Does anybody hold this session OF THIS USER'S?", asked by the worker a
  // focus request landed on. Answered only when it is that user's: for
  // anybody else's session this worker says nothing, as a worker that holds
  // no such session says nothing.
  signal?.answer(SESSION_HELD, ({ sessionId, userId }) => {
    const session = sessions.get(sessionId);
    return session && !session.closed && session.userId === userId ? { held: true as const } : undefined;
  });

  router.get('/events', authMiddleware, (req, res) => {
    const sessionId = typeof req.query.session === 'string' ? req.query.session : '';
    if (!sessionId) {
      res.status(400).json({ error: 'session query parameter is required' });
      return;
    }
    const userId = req.userId!;
    const viewer = { userId, email: req.userEmail };

    // SSE headers. `X-Accel-Buffering: no` tells nginx not to buffer the
    // response (would batch events behind a flush boundary, killing
    // latency). `Cache-Control: no-cache` + omitted `Content-Length`
    // signal "long-lived stream, don't cache."
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    // If a previous session with the same id is still registered (e.g.
    // browser refresh that reuses sessionStorage), close it gracefully
    // before we replace it: here, and on whichever other server-worker
    // holds it.
    supersede(sessionId);
    lastOpenedAt = Math.max(lastOpenedAt + 1, Date.now());
    const opening: Opening = { at: lastOpenedAt, by: signal?.workerId ?? '' };
    signal?.publish(SESSION_OPENED, { sessionId, opening });

    const session: ActiveSession = {
      sessionId,
      userId,
      focusedWorkspaceIds: [],
      opening,
      focusSet: null,
      closed: false,
      queue: Promise.resolve(),
      res,
      // Filled in below once `unsubscribe` + `heartbeat` exist.
      cleanup: () => {},
    };
    sessions.set(sessionId, session);

    // Every event this session hears goes through the delivery rule, in the
    // order it arrived: the verdict is async, the stream must not reorder.
    const push = (event: VersionControlEvent): void => {
      if (session.closed) return;
      const verdict = delivery.judge(event, viewer);
      session.queue = session.queue.then(async () => {
        const deliverable = await verdict;
        if (deliverable && !session.closed) writeSseEvent(res, deliverable, bus.mark);
      }).catch((err: unknown) => {
        log.warn(`write to session=${sessionId} failed:`, { err });
      });
    };

    const unsubscribe = bus.subscribe({
      sessionId,
      userId,
      getFocusedWorkspaceIds: () => session.focusedWorkspaceIds,
      push,
    });

    // Replay anything the client missed since their last seen id. Browsers
    // auto-send `Last-Event-ID` when EventSource reconnects, so this just
    // works — no client cooperation needed beyond using the standard API.
    //
    // The id a stream carries is `<mark>:<n>`: the number is the counter of
    // the server-worker that wrote it, and the mark says which one (see
    // `VersionControlEventBus.mark`). A reconnect that lands on another
    // worker, or on this one after a restart, brings a mark that is not this
    // bus's: its number means nothing here, so the client is told to refetch.
    const lastSeenHeader = req.headers['last-event-id'];
    const lastSeen = typeof lastSeenHeader === 'string' ? parseEventId(lastSeenHeader) : null;
    if (lastSeen !== null && lastSeen.n > 0) {
      const replay =
        lastSeen.mark === bus.mark
          ? bus.replayAfter(lastSeen.n, {
              userId,
              getFocusedWorkspaceIds: () => session.focusedWorkspaceIds,
            })
          : null;
      if (replay === null) {
        // Buffer evicted past the id, or an id another worker numbered — the
        // client must refetch from scratch rather than trust a partial replay.
        writeSseEvent(
          res,
          {
            id: 0,
            ts: new Date().toISOString(),
            kind: 'resync',
            reason:
              lastSeen.mark === bus.mark
                ? 'last-event-id too old; ring buffer evicted'
                : 'last-event-id was numbered by another server process',
          },
          bus.mark,
        );
      } else {
        // The same rule as live delivery, queued ahead of anything live.
        for (const event of replay) push(event);
      }
    }

    // eslint-disable-next-line bevel/no-worker-local-state -- the keep-alive of one open connection, which this worker holds; it ends with the connection
    const heartbeat = setInterval(() => {
      if (session.closed) return;
      // SSE comments start with `:` and are ignored by the EventSource
      // parser. Cheapest possible keep-alive payload.
      res.write(': heartbeat\n\n');
    }, HEARTBEAT_INTERVAL_MS);

    const cleanup = () => {
      if (session.closed) return;
      session.closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      // Only delete if we're still the registered session — a reconnect
      // for the same id may have already replaced us.
      if (sessions.get(sessionId) === session) {
        sessions.delete(sessionId);
      }
    };
    session.cleanup = cleanup;

    res.on('close', cleanup);
    res.on('error', cleanup);

    log.info(`open session=${sessionId} user=${userId} subscribers=${bus.size()}`);
  });

  router.post('/events/:sessionId/focus', authMiddleware, express.json(), async (req, res) => {
    const sessionId = String(req.params.sessionId ?? '');
    const userId = req.userId!;
    if (!sessionId) {
      res.status(400).json({ error: 'sessionId is required' });
      return;
    }
    const askedAt = performance.now();
    // Is this session THIS USER'S, on any worker? Asked about the two
    // together, never about the session alone: the worker that holds it
    // answers only when it is the asker's, here and on the others. A session
    // that is somebody else's is then exactly a session nobody holds, to the
    // code below and to the clock: no answer comes, the question runs out.
    const local = sessions.get(sessionId);
    const mine =
      local && !local.closed && local.userId === userId
        ? true
        : // The worker that holds the stream answers in milliseconds. A
          // session nobody answers for should not wait the question's full
          // default for its 404.
          (await signal?.ask(SESSION_HELD, { sessionId, userId }, { timeoutMs: SESSION_HELD_ASK_MS })) !== undefined;
    if (!mine) {
      // ONE answer for a session nobody holds and for a session that is
      // somebody else's. A user must never be able to set the focus of
      // another user's session (it would mirror that user's events into
      // their own connection), and must not learn from the refusal that the
      // session exists either: a 403 here against a 404 there told anyone
      // who could guess or was shown a session id that its owner is online.
      //
      // For the caller whose own session has gone, 404 is the signal to open
      // a new stream and POST focus again on success. (Browser EventSource
      // auto-reconnects, so this should be rare in practice.)
      //
      // And ONE time to answer, where the workers ask each other: a session
      // somebody holds is known at once, and one nobody holds only when the
      // question has run out. Answered as each became known, the refusal's
      // speed would say what its words no longer do. So every refusal is
      // given at the moment the slowest one would be.
      if (signal) {
        const left = SESSION_HELD_ASK_MS - (performance.now() - askedAt);
        if (left > 0) await new Promise<void>((resolve) => setTimeout(resolve, left));
      }
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const { workspaceId, alsoWatch } = (req.body ?? {}) as {
      workspaceId?: unknown;
      alsoWatch?: unknown;
    };
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      res.status(400).json({ error: 'workspaceId is required in body' });
      return;
    }
    // `alsoWatch` is optional and additive: the workspaces an open page reads
    // from besides the one in the address bar. Non-string and empty entries
    // are dropped rather than 400-ing the whole update — the primary focus is
    // the part the user's navigation depends on, and it is well-formed here.
    const extra = Array.isArray(alsoWatch)
      ? alsoWatch.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    // Primary first, de-duplicated: `matches` walks this list per event.
    const next = [...new Set([workspaceId, ...extra])].slice(0, MAX_WATCHED_WORKSPACES);
    // Set here when this worker holds the stream, and told to the others
    // either way: the stream may be on one of them, and during a reconnect
    // briefly on two.
    lastFocusSetAt = Math.max(lastFocusSetAt + 1, Date.now());
    const set: Opening = { at: lastFocusSetAt, by: signal?.workerId ?? '' };
    applyFocus(sessionId, userId, next, set);
    signal?.publish(SESSION_FOCUS, { sessionId, userId, focus: next, set });
    res.json({ status: 'ok', focusedWorkspaceId: workspaceId, focusedWorkspaceIds: next });
  });

  return router;
}

/**
 * Serialise `event` into the SSE wire format. Each frame is:
 *
 *   id: <event.id>
 *   data: <JSON payload>
 *   \n
 *
 * The `id` field is what the browser's EventSource exposes as
 * `event.lastEventId` and re-sends as `Last-Event-ID` on reconnect. With a
 * `mark` it is `<mark>:<n>`, which is what lets a reconnect be told apart
 * from one that reached another server process (see the replay above).
 * Data is a single line of JSON — never embedded newlines, which would
 * break the SSE parser. JSON.stringify guarantees that.
 */
function writeSseEvent(res: Response, event: VersionControlEvent, mark?: string): void {
  res.write(`id: ${mark === undefined ? event.id : `${mark}:${event.id}`}\n`);
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

/**
 * Read a `Last-Event-ID`: `<mark>:<n>`. An id with no mark (a stream opened
 * on a release before marks) reads as mark `''`, which no bus has, so its
 * client is told to refetch once. Null for anything that is not an id.
 */
function parseEventId(header: string): { mark: string; n: number } | null {
  const colon = header.lastIndexOf(':');
  const n = Number(colon === -1 ? header : header.slice(colon + 1));
  if (!Number.isFinite(n)) return null;
  return { mark: colon === -1 ? '' : header.slice(0, colon), n };
}

/** Re-exported so tests / future hooks can construct the response shape. */
export { writeSseEvent as _writeSseEventForTests };
export type { ActiveSession };
