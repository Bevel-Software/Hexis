import { describe, expect, it } from 'vitest';
import { NodesFollow } from '../nodes-follow.js';

/** A follower over reads that finish when the test says so. */
function harness() {
  const reads: string[] = [];
  const open: Array<() => void> = [];
  const read = (what: string) =>
    new Promise<void>((resolve) => {
      reads.push(what);
      open.push(resolve);
    });
  const follow = new NodesFollow({
    projectRepository: (key) => read(key),
    projectAll: () => read('*'),
    beforeAll: async () => {
      reads.push('prepare');
    },
  });
  /** Finish the read in flight and let what follows start. */
  const finish = async () => {
    open.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  return { follow, reads, finish, tick };
}

describe('the nodes following the default branches', () => {
  it('reads a repository whose default branch moved', async () => {
    const { follow, reads, finish } = harness();
    follow.repositoryMoved('handbook');
    expect(reads).toEqual(['handbook']);
    await finish();
    await follow.settled();
    expect(reads).toEqual(['handbook']);
  });

  it('reads once more, each repository once, for everything reported during a read', async () => {
    const { follow, reads, finish } = harness();
    follow.repositoryMoved('primary');
    follow.repositoryMoved('primary');
    follow.repositoryMoved('handbook');
    follow.repositoryMoved('primary');
    expect(reads).toEqual(['primary']);
    await finish();
    expect(reads).toEqual(['primary', 'primary']);
    await finish();
    expect(reads).toEqual(['primary', 'primary', 'handbook']);
    await finish();
    await follow.settled();
    expect(reads).toEqual(['primary', 'primary', 'handbook']);
  });

  it('reads every repository when the spaces changed, after what makes a new one readable', async () => {
    const { follow, reads, finish, tick } = harness();
    follow.spacesChanged();
    await tick();
    expect(reads).toEqual(['prepare', '*']);
    // A repository reported meanwhile is covered by nothing that ran before it: read after.
    follow.repositoryMoved('handbook');
    await finish();
    expect(reads).toEqual(['prepare', '*', 'handbook']);
    await finish();
    await follow.settled();
  });

  it('carries on after a read that fails', async () => {
    const reads: string[] = [];
    const follow = new NodesFollow({
      projectRepository: async (key) => {
        reads.push(key);
        if (key === 'broken') throw new Error('no such repository');
      },
      projectAll: async () => undefined,
    });
    follow.repositoryMoved('broken');
    await follow.settled();
    follow.repositoryMoved('handbook');
    await follow.settled();
    expect(reads).toEqual(['broken', 'handbook']);
  });

  it('waits at its stop for the read in flight, and starts no other', async () => {
    const { follow, reads, finish } = harness();
    follow.repositoryMoved('primary');
    follow.repositoryMoved('handbook');
    let stopped = false;
    const stopping = follow.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(stopped).toBe(false);
    await finish();
    await stopping;
    follow.repositoryMoved('primary');
    expect(reads).toEqual(['primary']);
  });
});
