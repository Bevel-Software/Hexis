/**
 * `check` until it answers something truthy, for up to `ms`: how a test waits
 * for what the server does after it has answered. A check that throws is asked
 * again, and its last error is named when the time is up. Asked often, because
 * the full-server tests wait like this hundreds of times in a run.
 */
export async function eventually<T>(
  what: string,
  check: () => Promise<T | null | undefined | false>,
  ms = 60_000,
  everyMs = 50,
): Promise<T> {
  const until = performance.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const got = await check();
      if (got) return got;
      last = undefined;
    } catch (err) {
      last = err;
    }
    if (performance.now() > until) throw new Error(`${what} did not happen within ${ms} ms${last ? `: ${String(last)}` : ''}`);
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}
