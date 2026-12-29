import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { authFetch, API_UNREACHABLE_EVENT, getToken, setToken } from '../api';

/** Counts API_UNREACHABLE_EVENT dispatches for the span of one test. */
function watchUnreachable(): { seen: () => number; stop: () => void } {
  let count = 0;
  const onEvent = (): void => {
    count += 1;
  };
  window.addEventListener(API_UNREACHABLE_EVENT, onEvent);
  return {
    seen: () => count,
    stop: () => window.removeEventListener(API_UNREACHABLE_EVENT, onEvent),
  };
}

/** The rejection `fetch` produces when its signal is aborted. */
function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError') as unknown as Error;
}

describe('authFetch transport-failure signalling', () => {
  let watcher: ReturnType<typeof watchUnreachable>;

  beforeEach(() => {
    vi.restoreAllMocks();
    watcher = watchUnreachable();
  });

  afterEach(() => {
    watcher.stop();
  });

  it('does NOT signal unreachable when the caller aborted its own request', async () => {
    // The binary viewers abort in flight on unmount and on every file switch.
    // Treating that as backend downtime probes /api/health and can raise the
    // maintenance overlay during ordinary navigation.
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(abortError());

    await expect(authFetch('/api/workspace/file')).rejects.toMatchObject({ name: 'AbortError' });
    expect(watcher.seen()).toBe(0);
  });

  it('does NOT signal unreachable when the abort carried a custom reason', async () => {
    // `abort(reason)` rejects the fetch with THAT value rather than an
    // AbortError, so the rejection alone cannot identify the abort.
    const controller = new AbortController();
    controller.abort('viewer closed');
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce('viewer closed');

    await expect(
      authFetch('/api/workspace/file', { signal: controller.signal }),
    ).rejects.toBe('viewer closed');
    expect(watcher.seen()).toBe(0);
  });

  it('does NOT signal unreachable when the aborted signal rode on a Request', async () => {
    const controller = new AbortController();
    controller.abort('viewer closed');
    const request = { signal: controller.signal } as unknown as Request;
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce('viewer closed');

    await expect(authFetch(request)).rejects.toBe('viewer closed');
    expect(watcher.seen()).toBe(0);
  });

  it('still signals unreachable when init overrides a Request that was already aborted', async () => {
    // `fetch` uses init's signal and ignores the Request's when both are
    // given, so a stale aborted signal on the Request must not mask a real
    // transport failure on the live one.
    const stale = new AbortController();
    stale.abort();
    const live = new AbortController();
    const request = { signal: stale.signal } as unknown as Request;
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(authFetch(request, { signal: live.signal })).rejects.toThrow('Failed to fetch');
    expect(watcher.seen()).toBe(1);
  });

  it('still signals unreachable when the connection genuinely fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(authFetch('/api/workspace/file')).rejects.toThrow('Failed to fetch');
    expect(watcher.seen()).toBe(1);
  });

  it('still signals unreachable when the proxy answers for a dead upstream', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ status: 503 } as Response);

    await authFetch('/api/workspace/file');
    expect(watcher.seen()).toBe(1);
  });
});

describe('authFetch application-level responses', () => {
  let watcher: ReturnType<typeof watchUnreachable>;
  beforeEach(() => {
    vi.restoreAllMocks();
    watcher = watchUnreachable();
  });
  afterEach(() => {
    watcher.stop();
  });

  it('a 503 the endpoint marked as its own does not signal; an unmarked 503 and a 502 still do', async () => {
    // `POST /api/sync` answers 503 when a branch could not be pulled and stamps
    // the response; a reverse proxy answering for a dead backend never does.
    const marked = (r: Response) => r.headers.get('x-hexis-sync') === 'result';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('{}', { status: 503, headers: { 'x-hexis-sync': 'result' } }),
    );
    await authFetch('/api/sync', { method: 'POST' }, { isApplicationResponse: marked });
    expect(watcher.seen()).toBe(0);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('<html>503</html>', { status: 503 }));
    await authFetch('/api/sync', { method: 'POST' }, { isApplicationResponse: marked });
    expect(watcher.seen()).toBe(1);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 502 }));
    await authFetch('/api/sync', { method: 'POST' }, { isApplicationResponse: marked });
    expect(watcher.seen()).toBe(2);
  });

  it('a network failure on such a call still signals', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(
      authFetch('/api/sync', { method: 'POST' }, { isApplicationResponse: () => true }),
    ).rejects.toThrow('Failed to fetch');
    expect(watcher.seen()).toBe(1);
  });
});

/**
 * Identical concurrent GETs share one request: a page that mounts several
 * readers of the same list asks the server once. Nothing outlives the
 * answer, and nothing that changes state is ever shared.
 */
describe('authFetch in-flight GET sharing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A fetch whose answers are held until released, one per request. */
  function heldFetch() {
    const release: Array<() => void> = [];
    let sent = 0;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      const n = ++sent;
      return new Promise<Response>((resolve) => {
        release.push(() => resolve(new Response(JSON.stringify({ n }), { status: 200 })));
      });
    });
    return { spy, releaseAll: () => release.splice(0).forEach((r) => r()) };
  }

  it('two concurrent identical GETs give one fetch and two readable bodies', async () => {
    const { spy, releaseAll } = heldFetch();
    const a = authFetch('/api/skills');
    const b = authFetch('/api/skills');
    releaseAll();
    const [ra, rb] = await Promise.all([a, b]);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(await ra.json()).toEqual({ n: 1 });
    expect(await rb.json()).toEqual({ n: 1 });
  });

  it('a GET sent after the first answer goes out again', async () => {
    const { spy, releaseAll } = heldFetch();
    const first = authFetch('/api/skills');
    releaseAll();
    await (await first).json();

    const second = authFetch('/api/skills');
    releaseAll();
    await (await second).json();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('never shares a POST, a GET with other headers, or one with its own signal', async () => {
    const { spy, releaseAll } = heldFetch();
    const sent = [
      authFetch('/api/things', { method: 'POST', body: '{}' }),
      authFetch('/api/things', { method: 'POST', body: '{}' }),
      authFetch('/api/things'),
      authFetch('/api/things', { headers: { Accept: 'text/plain' } }),
      authFetch('/api/things', { signal: new AbortController().signal }),
    ];
    releaseAll();
    await Promise.all(sent);
    expect(spy).toHaveBeenCalledTimes(5);
  });

  it('a failed shared GET fails for every caller, and the next one goes out', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const results = await Promise.allSettled([authFetch('/api/skills'), authFetch('/api/skills')]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(spy).toHaveBeenCalledTimes(1);

    spy.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await authFetch('/api/skills');
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('authFetch on a 401', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('clears the token the request carried', async () => {
    setToken('old');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 401 }));
    await authFetch('/api/me');
    expect(getToken()).toBeNull();
  });

  it('keeps a replacement stored while the refused request was in flight', async () => {
    // A password change hands back a new token while requests sent with the
    // old one are still out; their 401s arrive after it is stored.
    setToken('old');
    let answer: (r: Response) => void = () => {};
    vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(new Promise<Response>((resolve) => { answer = resolve; }));
    const inFlight = authFetch('/api/me');
    setToken('replacement');
    answer(new Response('', { status: 401 }));
    await inFlight;
    expect(getToken()).toBe('replacement');
  });
});
