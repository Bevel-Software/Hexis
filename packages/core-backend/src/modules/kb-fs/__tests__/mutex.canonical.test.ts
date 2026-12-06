import { describe, it, expect } from 'vitest';
import { WorkspaceIdMutex, WorkspaceMutex } from '../mutex.js';
import { LOCK_REFUSED } from '../../../contracts/state/index.js';

/**
 * `WorkspaceIdMutex`: a workspace id in either spelling — a route's decoded
 * `alice/feature`, a tool's `alice%2Ffeature` — takes the one key.
 */
describe('WorkspaceIdMutex', () => {
  /** A task that signals when it starts and ends only when released. */
  const held = () => {
    let release: () => void = () => {};
    let started: () => void = () => {};
    const begun = new Promise<void>((r) => { started = r; });
    const task = () =>
      new Promise<void>((resolve) => {
        release = resolve;
        started();
      });
    return { task, begun, release: () => release() };
  };
  const settled = () => new Promise<void>((r) => setImmediate(r));

  /**
   * A shared hold is refused while the key is held exclusively. Asked under
   * the other spelling of the same workspace, it must be refused all the
   * same: let in, a reader would run beside the one operation that was meant
   * to have the checkout to itself.
   */
  it('refuses a shared hold under one spelling while the other spelling holds the checkout', async () => {
    const mutex = new WorkspaceIdMutex();
    const first = held();
    const exclusive = mutex.run('alice/feature', first.task);
    await first.begun;
    expect(await mutex.tryShared('alice%2Ffeature', async () => 'in')).toBe(LOCK_REFUSED);
    expect(await mutex.tryShared('alice/feature', async () => 'in')).toBe(LOCK_REFUSED);
    first.release();
    await exclusive;
    expect(await mutex.tryShared('alice%2Ffeature', async () => 'in')).toBe('in');
  });

  it('queues the decoded and the encoded spelling of one workspace on the same key', async () => {
    const mutex = new WorkspaceIdMutex();
    const first = held();
    const order: string[] = [];
    const a = mutex.run('alice/feature', first.task).then(() => { order.push('decoded'); });
    await first.begun;
    const b = mutex.run('alice%2Ffeature', async () => { order.push('encoded'); });
    await settled();
    // The encoded spelling waits on the decoded one's reservation: nothing
    // has run until the first is released; then both do.
    expect(order).toEqual([]);
    first.release();
    await Promise.all([a, b]);
    expect([...order].sort()).toEqual(['decoded', 'encoded']);
  });

  it('is what the plain mutex is not: two spellings, two keys, no wait', async () => {
    const mutex = new WorkspaceMutex();
    const first = held();
    const order: string[] = [];
    const a = mutex.run('alice/feature', first.task).then(() => { order.push('decoded'); });
    await first.begun;
    await mutex.run('alice%2Ffeature', async () => { order.push('encoded'); });
    expect(order).toEqual(['encoded']);
    first.release();
    await a;
  });

  // What must outlast every git command of this process waits on this before it goes.
  it('is idle only once every exclusive hold has ended, whatever a holder threw and however long the last one takes', async () => {
    const mutex = new WorkspaceIdMutex();
    await mutex.idle();

    const first = held();
    const second = held();
    const a = mutex.run('main', first.task);
    const b = mutex.run('alice/feature', second.task);
    await Promise.all([first.begun, second.begun]);
    let idle = false;
    const waiting = mutex.idle().then(() => { idle = true; });

    first.release();
    await a;
    await settled();
    expect(idle).toBe(false);

    second.release();
    await b;
    await waiting;
    expect(idle).toBe(true);

    await expect(mutex.run('main', async () => { throw new Error('git failed'); })).rejects.toThrow('git failed');
    await mutex.idle();
  });

  it('runs no work when what the grant runs first refuses, and is idle afterwards', async () => {
    const mutex = new WorkspaceIdMutex(undefined, async () => { throw new Error('not present'); });
    let ran = false;
    await expect(mutex.run('main', async () => { ran = true; })).rejects.toThrow('not present');
    expect(ran).toBe(false);
    await mutex.idle();
  });

  it('leaves a protected branch (no slash, one spelling) and a malformed id as they are', async () => {
    const mutex = new WorkspaceIdMutex();
    const seen: string[] = [];
    await mutex.runAll(['main', 'bad%'], async () => { seen.push('ran'); });
    expect(seen).toEqual(['ran']);
  });
});
