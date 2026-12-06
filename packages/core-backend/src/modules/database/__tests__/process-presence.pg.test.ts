import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createDb, closeDb, type Database } from '../connection.js';
import { AdvisoryLease, AdvisoryLock, ProcessPresence } from '../advisory-lock.js';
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

  it('a process whose session the server ended is no longer counted, as one that died is not', async () => {
    const dead = process_();
    const survivor = process_();
    await dead.start();
    await survivor.start();
    expect((await alone(survivor)).answered).toBe(false);

    // Every session on this database but the survivor's and the admin's own: the "process" that dies.
    const survivorPid = await backendPidOf(survivor);
    await withPgAdmin((admin) =>
      admin.query(
        `select pg_terminate_backend(l.pid) from pg_locks l
          where l.locktype = 'advisory' and l.mode = 'ShareLock' and l.pid <> $1 and l.pid <> pg_backend_pid()
            and l.database = (select oid from pg_database where datname = $2)`,
        [survivorPid, databaseName(db)],
      ),
    );
    await expect.poll(async () => (await alone(survivor)).answered, { timeout: 10_000 }).toBe(true);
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

function databaseName(db: Database): string {
  return new URL(String(db.$client.options.connectionString)).pathname.slice(1);
}

/** The backend of the session `presence` is present on. */
async function backendPidOf(presence: ProcessPresence): Promise<number> {
  // Its shared hold is the only one it has outside `whileAlone`; with two processes present there are two
  // shared holders, so the session is told apart by its own answer.
  const client = (presence as unknown as { client: { query(text: string): Promise<{ rows: Array<{ pid: number }> }> } }).client;
  return (await client.query('select pg_backend_pid() as pid')).rows[0]!.pid;
}
