import { afterEach, describe, expect, it, vi } from 'vitest';
import { listSkillUsage } from '../services/library.api';
import { API_UNREACHABLE_EVENT } from '../../../lib/api';

/** Counts API_UNREACHABLE_EVENT dispatches for the span of one test. */
function unreachableEvents() {
  let count = 0;
  const onEvent = () => {
    count += 1;
  };
  window.addEventListener(API_UNREACHABLE_EVENT, onEvent);
  return {
    get count() {
      return count;
    },
    stop: () => window.removeEventListener(API_UNREACHABLE_EVENT, onEvent),
  };
}

/**
 * The usage endpoint answers 503 when one of its sources is degraded — an
 * ordinary result of the endpoint, not the backend being down. Its answers
 * carry `X-Hexis-Skill-Usage: result`, which a reverse proxy answering for a
 * dead backend never sets, so only a marked 503 stays out of the
 * maintenance-overlay signal.
 */
describe('listSkillUsage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('treats the endpoint\'s own marked 503 as an answer, not as an unreachable backend', async () => {
    const events = unreachableEvents();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: 'The skill usage numbers are not available right now' }), {
          status: 503,
          headers: { 'x-hexis-skill-usage': 'result' },
        }),
      ),
    );
    await expect(listSkillUsage(new AbortController().signal)).rejects.toThrow();
    expect(events.count).toBe(0);
    events.stop();
  });

  it('still signals an unmarked 503, which a proxy may have answered', async () => {
    const events = unreachableEvents();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>503</html>', { status: 503 })),
    );
    await expect(listSkillUsage(new AbortController().signal)).rejects.toThrow();
    expect(events.count).toBe(1);
    events.stop();
  });
});
