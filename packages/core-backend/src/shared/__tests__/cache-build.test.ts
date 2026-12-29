import { describe, it, expect, vi, afterEach } from 'vitest';
import { cacheBuild, logCacheBuild } from '../cache-build.js';
import { diagnostics } from '../diagnostics/registry.js';

afterEach(() => vi.restoreAllMocks());

describe('cache-build', () => {
  it('logs only metadata and gives concurrent attempts different process-local identifiers', async () => {
    const lines = vi.spyOn(console, 'log').mockImplementation(() => {});
    const value = { privateContent: 'must not appear' };
    await Promise.all([
      cacheBuild({ cache: 'skills', workspaceId: 'main', generation: 3 }, async () => value),
      cacheBuild({ cache: 'skills', workspaceId: 'main', generation: 3 }, async () => value),
    ]);
    expect(lines).toHaveBeenCalledTimes(2);
    const first = lines.mock.calls[0]!;
    const second = lines.mock.calls[1]!;
    expect(first[0]).toBe('[cache-build] build finished');
    expect(Object.keys(first[1]).sort()).toEqual(['build', 'cache', 'generation', 'ms', 'ok', 'startedAt', 'workspaceId']);
    expect(first[1]).toEqual({ cache: 'skills', workspaceId: 'main', generation: 3,
      build: expect.any(Number), startedAt: expect.any(String), ms: expect.any(Number), ok: true });
    expect(Number.isFinite(Date.parse(first[1].startedAt))).toBe(true);
    expect(first[1].ms).toBeGreaterThanOrEqual(0);
    expect(first[1].build).not.toBe(second[1].build);
    expect(JSON.stringify(lines.mock.calls)).not.toContain('must not appear');
  });

  it('preserves the result and the rejection without logging error content', async () => {
    const lines = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = {};
    expect(await cacheBuild({ cache: 'tools', generation: 0 }, async () => result)).toBe(result);
    expect(diagnostics.recentBuilds()[0]).toMatchObject({ cache: 'tools', generation: 0, ok: true });
    const error = new Error('private failure');
    await expect(cacheBuild({ cache: 'tools', generation: 0 }, () => Promise.reject(error))).rejects.toBe(error);
    expect(diagnostics.recentBuilds()[0]).toMatchObject({ cache: 'tools', generation: 0, ok: false });
    expect(lines).toHaveBeenCalledTimes(2);
    expect(lines.mock.calls[1]![1].ok).toBe(false);
    expect(JSON.stringify(lines.mock.calls)).not.toContain('private failure');
  });

  it('filters extra fields supplied to the log helper', () => {
    const lines = vi.spyOn(console, 'log').mockImplementation(() => {});
    const line = { cache: 'tools' as const, generation: 1, build: 7, startedAt: '2026-10-22T00:00:00.000Z', ms: 5, ok: true, content: 'private' };
    logCacheBuild(line);
    expect(lines.mock.calls[0]![1]).not.toHaveProperty('content');
    expect(lines.mock.calls[0]![1]).not.toHaveProperty('workspaceId');
  });
});
