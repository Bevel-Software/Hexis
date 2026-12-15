import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { configureSpaces, firstSpaces } from '../../../__tests__/space-addresses';
import { anyDefaultBranch } from '../../spaces';
import { useLibraryData } from '../hooks/useLibraryData';

/**
 * A deployment with no space has no repository and so no workspace: the
 * library's data never asks `/api/workspace//…` (an empty workspace id).
 * The network is the assertion surface: every URL asked is recorded.
 */

const asked: string[] = [];
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  asked.length = 0;
  configureSpaces([]);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      asked.push(url);
      // A catalogue that still lists an item (a personal plugin's skill), so the access probes have paths to ask about.
      if (/\/api\/skills(\?|$)/.test(url)) {
        return json({ skills: [{ name: 'mine', description: '', version: '1', path: 'Plugins/personal-u1/mine', plugins: [] }] });
      }
      if (url.includes('/api/secrets/tools')) return json({ tools: [] });
      return json({ skills: [], tools: [], results: {}, changeRequests: [], items: [] });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  configureSpaces(firstSpaces());
});

describe('the library data on a deployment with no space', () => {
  it('has no default branch to ask', () => {
    expect(anyDefaultBranch()).toBe('');
  });

  it('asks nothing of an empty workspace id', async () => {
    const { result } = renderHook(() => useLibraryData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(asked.some((u) => u.includes('/api/skills'))).toBe(true);
    expect(asked.filter((u) => u.includes('/api/workspace//'))).toEqual([]);
  });
});
