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

  // Where the deployment removes what a dead git process left in a checkout: once per checkout, inside the hold, first.
  it('runs what the grant runs first once per checkout, in its canonical spelling, before the work; not for a shared holder', async () => {
    const seen: string[] = [];
    const mutex = new WorkspaceIdMutex(undefined, async (key) => { seen.push(`granted ${key}`); });
    await mutex.runAll(['alice/feature', 'alice%2Ffeature', 'main'], async () => { seen.push('work'); });
    expect(seen).toEqual(['granted alice%2Ffeature', 'granted main', 'work']);

    seen.length = 0;
    expect(await mutex.tryShared('main', async () => 'read')).toBe('read');
    expect(seen).toEqual([]);

    const refusing = new WorkspaceIdMutex(undefined, async () => { throw new Error('refused'); });
    let ran = false;
    await expect(refusing.run('main', async () => { ran = true; })).rejects.toThrow('refused');
    expect(ran).toBe(false);
  });

  it('leaves a protected branch (no slash, one spelling) and a malformed id as they are', async () => {
    const mutex = new WorkspaceIdMutex();
    const seen: string[] = [];
    await mutex.runAll(['main', 'bad%'], async () => { seen.push('ran'); });
    expect(seen).toEqual(['ran']);
  });
});
