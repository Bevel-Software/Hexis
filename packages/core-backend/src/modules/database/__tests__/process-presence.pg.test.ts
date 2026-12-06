import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createDb, closeDb, type Database } from '../connection.js';
import { AdvisoryLease, AdvisoryLock, ProcessPresence, ServerPresenceError } from '../advisory-lock.js';
import { PG_ADMIN_URL, PG_TEST_TIMEOUT, dropScratchDatabases, scratchDatabaseUrl, withPgAdmin } from '../../../__tests__/pg-scratch.js';

/**
 * The presence of a server process among the others, on a real Postgres: the
 * claim is about which sessions the server lets hold which lock together, so
 * nothing short of the server answers it. Each `ProcessPresence` here stands
 * for one process (it has a session of its own, as a process does).
 *
 * Runs where `TEST_DATABASE_URL` names a server; works in a scratch database.
 */
describe.skipIf(!PG_ADMIN_URL)('ProcessPresence', () => {
  let db: Database;
  const made: ProcessPresence[] = [];
  const leases: AdvisoryLease[] = [];

  const process_ = (tenantKey = ''): ProcessPresence => {
    const presence = new ProcessPresence(db, { tenantKey });
    made.push(presence);
    return presence;
  };
  /**
   * A process whose sessions the test can see: each connection it opens is
   * the one handed in (`connect`), kept here in the order they were opened.
   */
  const watchedProcess = (): { presence: ProcessPresence; sessions: pg.Client[] } => {
    const sessions: pg.Client[] = [];
    const presence = new ProcessPresence(db, {
      connect: async () => {
        const client = new pg.Client({ connectionString: String(db.$client.options.connectionString) });
        await client.connect();
        sessions.push(client);
        return client;
      },
    });
    made.push(presence);
    return { presence, sessions };
  };
  /** End a session from the server's side, as a database restart or a dropped network does. */
  const dropSession = async (session: pg.Client): Promise<void> => {
    const { rows } = await session.query<{ pid: number }>('select pg_backend_pid() as pid');
    await withPgAdmin((admin) => admin.query('select pg_terminate_backend($1)', [rows[0]!.pid]));
  };
  /** Whether `presence` is alone, and whether the work it was given ran. */
  const alone = async (presence: ProcessPresence, leaseHeldHere?: () => boolean): Promise<{ answered: boolean; ran: boolean }> => {
    let ran = false;
    const answered = await presence.whileAlone(async () => {
      ran = true;
    }, leaseHeldHere);
    return { answered, ran };
  };

  beforeAll(async () => {
    db = createDb(await scratchDatabaseUrl('hexis_presence'));
  }, PG_TEST_TIMEOUT);

  afterEach(async () => {
    for (const presence of made.splice(0)) await presence.stop();
    for (const lease of leases.splice(0)) await lease.release();
  });

  afterAll(async () => {
    await closeDb(db);
    await dropScratchDatabases();
  }, PG_TEST_TIMEOUT);

  it('a process on its own is alone, and stays present afterwards', async () => {
    const only = process_();
    await only.start();
    expect(await alone(only)).toEqual({ answered: true, ran: true });
    // The exclusive hold is given back and the shared one kept: a second process is present beside it at once.
    const second = process_();
    await second.start();
    expect(await alone(only)).toEqual({ answered: false, ran: false });
  });

  it('two processes present together: neither is alone, until one stops', async () => {
    const outgoing = process_();
    const replacement = process_();
    await outgoing.start();
    await replacement.start();

    expect(await alone(outgoing)).toEqual({ answered: false, ran: false });
    expect(await alone(replacement)).toEqual({ answered: false, ran: false });
    // A refusal holds nothing back: asked again, the answer is the same and nobody is blocked.
    expect(await alone(replacement)).toEqual({ answered: false, ran: false });

    await outgoing.stop();
    expect(await alone(replacement)).toEqual({ answered: true, ran: true });
  });

  it('a process whose session dropped while it lives on asks to be present again on its own', async () => {
    const living = watchedProcess();
    const other = process_();
    await living.presence.start();
    await other.start();

    await dropSession(living.sessions[0]!);

    // Nobody called it: the loss itself asks for the new session.
    await expect.poll(() => living.sessions.length, { timeout: 10_000 }).toBe(2);
    await living.presence.ensure();
    expect(await alone(other)).toEqual({ answered: false, ran: false });
  });

  it('ensure answers only once the process is present again, so work behind it is never uncounted', async () => {
    const living = watchedProcess();
    const other = process_();
    await living.presence.start();
    await other.start();
    await dropSession(living.sessions[0]!);

    // Whether or not the loss has been noticed yet, after `ensure` the other process counts this one.
    await expect.poll(async () => {
      await living.presence.ensure();
      return (await alone(other)).answered;
    }, { timeout: 10_000 }).toBe(false);
    // Present, it costs nothing more: no further session is opened.
    const opened = living.sessions.length;
    await living.presence.ensure();
    await living.presence.ensure();
    expect(living.sessions.length).toBe(opened);
  });

  it('ensure waits while another process works alone, then answers', async () => {
    const working = process_();
    await working.start();
    const late = process_();
    const order: string[] = [];
    let ensuring: Promise<void> | undefined;

    await working.whileAlone(async () => {
      ensuring = late.ensure().then(() => void order.push('late may write'));
      await new Promise((resolve) => setTimeout(resolve, 300));
      order.push('removal done');
    });
    await ensuring;

    expect(order).toEqual(['removal done', 'late may write']);
  });

  it('ensure rejects, retryable, when the process cannot be present: stopped, or the database does not answer', async () => {
    const stopped = process_();
    await stopped.start();
    await stopped.stop();
    await expect(stopped.ensure()).rejects.toBeInstanceOf(ServerPresenceError);

    const unreachable = new ProcessPresence(db, {
      connect: async () => {
        throw new Error('connection refused');
      },
    });
    made.push(unreachable);
    const err = await unreachable.ensure().then(() => null, (e: unknown) => e as ServerPresenceError);
    expect(err).toBeInstanceOf(ServerPresenceError);
    expect(err?.status).toBe(503);
    expect(err?.message).not.toContain('connection refused');
  });

  it('a process that starts while another works alone waits for that work, then both are present', async () => {
    const first = process_();
    await first.start();
    const late = process_();
    let lateStarted = false;
    let starting: Promise<void> | undefined;
    const order: string[] = [];

    const answered = await first.whileAlone(async () => {
      starting = late.start().then(() => {
        lateStarted = true;
        order.push('late present');
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(lateStarted).toBe(false);
      order.push('work done');
    });
    await starting;

    expect(answered).toBe(true);
    expect(order).toEqual(['work done', 'late present']);
    expect((await alone(first)).answered).toBe(false);
  });

  it('is not alone while a process it cannot see holds the commit-worker lease: an outgoing one of an older build', async () => {
    const olderBuild = new AdvisoryLease(db, AdvisoryLock.CommitWorker);
    leases.push(olderBuild);
    expect(await olderBuild.tryAcquire()).toBe(true);
    const replacement = process_();
    await replacement.start();

    expect(await alone(replacement)).toEqual({ answered: false, ran: false });

    await olderBuild.release();
    expect(await alone(replacement)).toEqual({ answered: true, ran: true });
    // The look at the lease kept nothing of it: it can be taken as before.
    expect(await olderBuild.tryAcquire()).toBe(true);
  });

  it('is alone while holding the commit-worker lease itself', async () => {
    const ownLease = new AdvisoryLease(db, AdvisoryLock.CommitWorker);
    leases.push(ownLease);
    expect(await ownLease.tryAcquire()).toBe(true);
    const holder = process_();
    await holder.start();

    expect(await alone(holder, () => ownLease.held)).toEqual({ answered: true, ran: true });
  });

  it('processes of two knowledge bases in one database do not count each other', async () => {
    const a = process_('tenant_a');
    const b = process_('tenant_b');
    await a.start();
    await b.start();
    expect((await alone(a)).answered).toBe(true);
    expect((await alone(b)).answered).toBe(true);
  });

  it('what the work throws reaches the caller, and the process can be alone again afterwards', async () => {
    const only = process_();
    await only.start();
    await expect(
      only.whileAlone(async () => {
        throw new Error('the unlink failed');
      }),
    ).rejects.toThrow('the unlink failed');
    const second = process_();
    // Not held up by an exclusive hold left behind.
    await second.start();
    await second.stop();
    expect((await alone(only)).answered).toBe(true);
  });

  it('a stopped process is not present and answers that it is not alone', async () => {
    const stopped = process_();
    await stopped.start();
    await stopped.stop();
    expect(await alone(stopped)).toEqual({ answered: false, ran: false });
    const other = process_();
    await other.start();
    expect((await alone(other)).answered).toBe(true);
  });
});
