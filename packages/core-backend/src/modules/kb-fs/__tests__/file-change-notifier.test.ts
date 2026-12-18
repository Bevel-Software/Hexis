import { describe, it, expect, vi } from 'vitest';
import type { AuthUser } from '@bevel-software/platform-shared';
import { FileChangeNotifier, type FilesChange } from '../file-change-notifier.js';
import { MemorySignalHub } from '../../../__tests__/memory-signal-hub.js';

const USER: AuthUser = { id: 'u1', email: 'alice@example.com', name: 'Alice' };

const change = (paths: string[]): FilesChange => ({
  workspaceId: 'ws',
  branch: 'feat',
  paths,
  byUser: USER,
});

describe('FileChangeNotifier', () => {
  it('fans one batched change out to every listener', () => {
    const notifier = new FileChangeNotifier();
    const a = vi.fn();
    const b = vi.fn();
    notifier.onFilesChanged(a, 'every-worker');
    notifier.onFilesChanged(b, 'origin-worker');
    notifier.emit(change(['x/Tools/a.tool', 'x/Knowledge/B.md']));
    // Both hear the one change, shaped: paths sorted.
    const shaped = change(['x/Knowledge/B.md', 'x/Tools/a.tool']);
    expect(a).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledWith(shaped);
    expect(b).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledWith(shaped);
  });

  it('a throwing listener never blocks the others (commit isolation)', () => {
    const notifier = new FileChangeNotifier();
    const boom = vi.fn(() => {
      throw new Error('boom');
    });
    const after = vi.fn();
    notifier.onFilesChanged(boom, 'every-worker');
    notifier.onFilesChanged(after, 'every-worker');
    expect(() => notifier.emit(change(['x/A.md']))).not.toThrow();
    expect(after).toHaveBeenCalledOnce();
  });

  it('a listener whose promise rejects is isolated too — the rejection is caught, the others heard', async () => {
    const notifier = new FileChangeNotifier();
    const after = vi.fn();
    notifier.onFilesChanged(async () => Promise.reject(new Error('boom, later')), 'every-worker');
    notifier.onFilesChanged(after, 'every-worker');
    expect(() => notifier.emit(change(['x/A.md']))).not.toThrow();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(after).toHaveBeenCalledOnce();
  });

  it('an empty path list emits nothing; unsubscribe stops delivery', () => {
    const notifier = new FileChangeNotifier();
    const listener = vi.fn();
    const unsubscribe = notifier.onFilesChanged(listener, 'every-worker');
    notifier.emit(change([]));
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
    notifier.emit(change(['x/A.md']));
    expect(listener).not.toHaveBeenCalled();
  });

  it('hands every listener the paths sorted and unique: the shape of the contract is made here, once', () => {
    const notifier = new FileChangeNotifier();
    const heard: FilesChange[] = [];
    notifier.onFilesChanged((c) => void heard.push(c), 'every-worker');
    notifier.emit(change(['x/B.md', 'x/A.md', 'x/B.md']));
    expect(heard).toEqual([change(['x/A.md', 'x/B.md'])]);
  });

  it('refuses a listener that does not say which server-workers hear it', () => {
    const notifier = new FileChangeNotifier();
    expect(() => notifier.onFilesChanged(vi.fn(), undefined as never)).toThrow(/audience/);
  });

  describe('with several server-workers', () => {
    it('a commit on one worker reaches every-worker listeners everywhere and origin-worker listeners only there', async () => {
      const hub = new MemorySignalHub();
      const a = new FileChangeNotifier(hub.join('a'));
      const b = new FileChangeNotifier(hub.join('b'));
      const heard: string[] = [];
      a.onFilesChanged(() => void heard.push('a:cache'), 'every-worker');
      a.onFilesChanged(() => void heard.push('a:effect'), 'origin-worker');
      b.onFilesChanged((c) => void heard.push(`b:cache:${c.paths.join('+')}`), 'every-worker');
      b.onFilesChanged(() => void heard.push('b:effect'), 'origin-worker');
      a.emit(change(['x/B.md', 'x/A.md']));
      // Where the commit landed, both have run before `emit` returns.
      expect(heard).toEqual(['a:cache', 'a:effect']);
      await hub.settled();
      expect(heard).toEqual(['a:cache', 'a:effect', 'b:cache:x/A.md+x/B.md']);
    });
  });
});
