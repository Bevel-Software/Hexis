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
import { randomBytes } from 'node:crypto';
import type { ISharedState, ISignal, SignalTopic, StoreDeclaration } from '../../contracts/state/index.js';

/**
 * WHAT THE SERVER-WORKERS MUST AGREE ON ABOUT A SESSION: which of the streams
 * opened for it is the one that stays, and what it is looking at. One record
 * per session, where every worker reads it.
 *
 * A session is ONE USER'S: it is named by the user and the id their browser
 * chose, together ({@link sessionKey}), in the record, in the signal and in
 * what each worker holds. Two users who present the same id have two
 * sessions that never meet, so nobody can end, replace or steer another
 * user's stream by knowing or guessing its id, and "is this session mine?"
 * is the same question as "is there such a session?".
 *
 * A stream is held by the worker that accepted it, and the requests about it
 * (a reconnect, a focus) land on any worker. Told to each other as signals
 * that carried the state, two openings at once each ended the other, and an
 * older focus that arrived late replaced a newer one. So an opening and a
 * focus WRITE the record (every write of a key is ordered by the database),
 * and the signal says only which session's record changed; the worker
 * holding a stream for it reads the record and does what it says. Late,
 * repeated or reordered tellings then change nothing: each read is of the
 * record as it is.
 */
interface SessionRecord {
  /** The stream that stays: the one whose opening wrote the record last. */
  holder: string;
  focus: string[];
}
const EVENT_SESSIONS: StoreDeclaration<SessionRecord> = { name: 'event-sessions' };
/** The record of this session changed. Names the session (by its key), and carries nothing of its state. */
const SESSION_CHANGED: SignalTopic<{ session: string }> = { name: 'event-session-changed' };
/** A session's name everywhere the workers keep or exchange it: the user, then the id their browser chose. */
const sessionKey = (userId: string, sessionId: string): string => `${encodeURIComponent(userId)}/${sessionId}`;
/**
 * How long a session's record lives. Longer than a browser tab keeps one
 * stream; a stream that outlives it is ended the next time its worker looks
 * at the record, and the browser's EventSource opens a new one.
 */
const SESSION_RECORD_TTL_MS = 24 * 60 * 60_000;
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
  /** This stream's own mark: the session's record names the stream that stays by it. */
  holder: string;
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
   * The deployment's state services. A session's stream is held by the
   * server-worker that accepted it, and the requests about it land on any
   * other: with these, what the workers must agree on about a session is a
   * record they all read (see {@link SessionRecord}). Absent (a harness with
   * one router), a session is what this router holds and nothing more.
   */
  state?: { signal: ISignal; shared: ISharedState },
): express.Router {
  const router = express.Router();
  const signal = state?.signal;
  const records = state?.shared.store(EVENT_SESSIONS);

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
   * End this worker's stream for the session `key` names, if it holds one: a
   * newer stream for the same session has opened, here or on another worker.
   * Two streams for one session would double-fire every event to that
   * browser, and the old response would linger in keep-alive until the
   * network timed it out.
   */
  const supersede = (key: string): void => {
    const existing = sessions.get(key);
    if (!existing || existing.closed) return;
    const sessionId = existing.sessionId;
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

  /** Put `next` in this worker's stream for the session. */
  const setFocus = (session: ActiveSession, next: string[]): void => {
    const previous = session.focusedWorkspaceIds;
    if (previous.length === next.length && previous.every((id, i) => id === next[i])) return;
    session.focusedWorkspaceIds = next;
    log.info(`FOCUS session=${session.sessionId} user=${session.userId} ${previous.join(',') || '(none)'} → ${next.join(',')}`);
  };

  /**
   * Make this worker's stream for the session, if it holds one, what the
   * session's record says: looking at what the record says when the record
   * names this stream as the one that stays, and ended otherwise. Otherwise
   * is a record that names another stream (a newer one was opened, here or
   * on another worker; two streams for one session would write every event
   * to that browser twice) and NO record: the stream it named was replaced
   * by one that has since closed, or the record ran out. A stream nobody can
   * find or steer any more is ended, and the browser's EventSource opens a
   * new one.
   */
  const followRecord = async (key: string): Promise<void> => {
    if (!records) return;
    const held = sessions.get(key);
    if (!held || held.closed) return;
    const record = await records.get(key);
    // Looked at again: the read took a moment. The stream may have gone, or
    // been replaced here by a newer one, which this read (made before that
    // one opened) says nothing about; its own opening reads the record.
    if (held.closed || sessions.get(key) !== held) return;
    if (record?.holder !== held.holder) supersede(key);
    else setFocus(held, record.focus);
  };

  /**
   * The sessions of this worker whose record may have changed. Filled by
   * what says so (another worker's telling, a gap, a request here), emptied
   * by the one reader below.
   */
  const changed = new Set<string>();
  signal?.on(SESSION_CHANGED, 'every-worker', ({ session }, origin) => {
    if (!origin.local && sessions.has(session)) changed.add(session);
  });
  // Tellings may have been missed: every stream held here is looked at again.
  signal?.onGap(() => {
    for (const key of sessions.keys()) changed.add(key);
  });
  // Registered AFTER the two above, which run first and name the sessions:
  // this reads their records, one read at a time, and again until it can.
  const recordsFollowed = signal?.follow(SESSION_CHANGED, async () => {
    for (const key of [...changed]) {
      // Taken out BEFORE the read, so that a telling that arrives during it
      // puts the session back and it is read once more; put back when the
      // read fails, so that it is made again.
      changed.delete(key);
      try {
        await followRecord(key);
      } catch (err) {
        changed.add(key);
        throw err;
      }
    }
  });

  /**
   * Openings of ONE session on THIS worker, one at a time. Which stream stays
   * is what the record says, and the record says the opening written last.
   * Two openings whose writes were out at once could be answered in the
   * other order than they were written: the one written last would register
   * first and be ended by the other as "the older one here", and the other
   * would then be ended by the record. In turn, an opening is written and
   * registered before the next one of its session is written, so the order
   * streams are registered in here is the order the record was written in.
   * (Openings on different workers need no turn: each worker holds one of
   * the streams, and reads the record to learn whether it stays.)
   */
  const openingTurns = new Map<string, Promise<void>>();
  const inTurn = (key: string, opening: () => Promise<void>): Promise<void> => {
    const before = openingTurns.get(key) ?? Promise.resolve();
    const turn = before.then(opening);
    const settled = turn.catch(() => undefined);
    openingTurns.set(key, settled);
    void settled.then(() => {
      if (openingTurns.get(key) === settled) openingTurns.delete(key);
    });
    return turn;
  };

  router.get('/events', authMiddleware, (req, res) => {
    const sessionId = typeof req.query.session === 'string' ? req.query.session : '';
    if (!sessionId) {
      res.status(400).json({ error: 'session query parameter is required' });
      return;
    }
    void inTurn(sessionKey(req.userId!, sessionId), () => open(req, res, sessionId)).catch((err: unknown) => {
      log.error(`opening session=${sessionId} failed:`, { err });
      if (!res.headersSent) res.status(500).json({ error: 'The event stream could not be opened.' });
      else res.destroy();
    });
  });

  /** Open one stream: write the opening, then register the stream. Run in the session's turn (see {@link inTurn}). */
  const open = async (req: express.Request, res: Response, sessionId: string): Promise<void> => {
    const userId = req.userId!;
    const viewer = { userId, email: req.userEmail };
    const key = sessionKey(userId, sessionId);

    // The opening is WRITTEN before the stream exists: this stream is the one
    // that stays for the session until a later opening writes over it. Of two
    // openings at once, on two workers, the database takes one write last,
    // and both workers read the same answer to which stream stays.
    const holder = randomBytes(8).toString('hex');
    if (records) {
      try {
        await records.set(key, { holder, focus: [] }, { ttlMs: SESSION_RECORD_TTL_MS });
      } catch (err) {
        // The browser's EventSource opens again by itself.
        log.warn(`could not record the opening of session=${sessionId}:`, { err });
        res.status(503).json({ error: 'The event stream could not be opened; try again.' });
        return;
      }
      // The browser went away while the opening was written: there is no
      // stream to hold, and nothing below would ever hear it close. The
      // record goes with it, unless a later opening has already replaced it.
      if (req.socket.destroyed || res.destroyed) {
        void records
          .update(key, (current) => (current?.holder === holder ? undefined : current))
          .catch((err: unknown) => log.debug(`could not remove the record of session=${sessionId}:`, { err }));
        return;
      }
    }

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
    // before we replace it: here, and, by the telling below, on whichever
    // other server-worker holds it.
    supersede(key);

    const session: ActiveSession = {
      sessionId,
      userId,
      holder,
      focusedWorkspaceIds: [],
      closed: false,
      queue: Promise.resolve(),
      res,
      // Filled in below once `unsubscribe` + `heartbeat` exist.
      cleanup: () => {},
    };
    sessions.set(key, session);
    signal?.publish(SESSION_CHANGED, { session: key });
    // An opening written AFTER this one may have been told before this
    // stream was registered here, to a worker that then held nothing for the
    // session: the record is read once now, so this stream ends if it is not
    // the one that stays.
    if (recordsFollowed) {
      changed.add(key);
      recordsFollowed.read().catch((err: unknown) => log.warn(`could not read the record of session=${sessionId}:`, { err }));
    }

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
      // The bus keeps one subscriber per session, and a session is one user's.
      sessionId: key,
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
      if (sessions.get(key) === session) {
        sessions.delete(key);
      }
      // The record goes with the stream it names, and only with that one: a
      // later opening's record is not this stream's to remove. Left behind
      // when this fails, it runs out by its lifetime.
      void records
        ?.update(key, (current) => (current?.holder === holder ? undefined : current))
        .catch((err: unknown) => log.debug(`could not remove the record of session=${sessionId}:`, { err }));
    };
    session.cleanup = cleanup;

    res.on('close', cleanup);
    res.on('error', cleanup);

    log.info(`open session=${sessionId} user=${userId} subscribers=${bus.size()}`);
  };

  router.post('/events/:sessionId/focus', authMiddleware, express.json(), async (req, res) => {
    const sessionId = String(req.params.sessionId ?? '');
    const userId = req.userId!;
    if (!sessionId) {
      res.status(400).json({ error: 'sessionId is required' });
      return;
    }
    // ONE answer for a session nobody holds and for a session that is
    // somebody else's, because they are ONE CASE: a session is named by its
    // user and its id together, so another user's session of this id is not
    // a session this caller can name at all. A user can therefore never set
    // the focus of another user's session (it would mirror that user's
    // events into their own connection), and learns nothing from the
    // refusal, by its words or by how long it took.
    //
    // For the caller whose own session has gone, 404 is the signal to open
    // a new stream and POST focus again on success. (Browser EventSource
    // auto-reconnects, so this should be rare in practice.)
    const notFound = (): void => void res.status(404).json({ error: 'Session not found' });
    const key = sessionKey(userId, sessionId);
    const local = sessions.get(key);
    let exists: boolean;
    try {
      exists = records ? (await records.get(key)) !== undefined : local !== undefined && !local.closed;
    } catch (err) {
      log.warn(`could not read the record of session=${sessionId}:`, { err });
      res.status(503).json({ error: 'The focus could not be set; try again.' });
      return;
    }
    if (!exists) return notFound();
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
    if (!records) {
      if (local && !local.closed) setFocus(local, next);
      res.json({ status: 'ok', focusedWorkspaceId: workspaceId, focusedWorkspaceIds: next });
      return;
    }
    // WRITTEN to the session's record, whichever worker holds its stream:
    // of two settings accepted by two workers, the database takes one last,
    // and that is the focus for every worker. Looked at once more under the
    // record's lock: the session may have closed since it was read above.
    let written = false;
    try {
      await records.update(key, (current) => {
        written = current !== undefined;
        return current ? { ...current, focus: next } : current;
      });
    } catch (err) {
      log.warn(`could not set the focus of session=${sessionId}:`, { err });
      res.status(503).json({ error: 'The focus could not be set; try again.' });
      return;
    }
    if (!written) return notFound();
    // The focus IS set from here on, whatever happens below: it is in the
    // record. Told to the worker that holds the stream, which reads the
    // record; and read here too, in case that worker is this one. A read
    // that fails here is made again by the catch-up, like any other.
    signal?.publish(SESSION_CHANGED, { session: key });
    if (recordsFollowed && sessions.has(key)) {
      changed.add(key);
      await recordsFollowed
        .read()
        .catch((err: unknown) => log.warn(`could not read the record of session=${sessionId}; it is read again shortly:`, { err }));
    }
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
