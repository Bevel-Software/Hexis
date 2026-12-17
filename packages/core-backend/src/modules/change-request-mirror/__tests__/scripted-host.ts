/** One request a suite's stand-in for a git host received. */
export interface HostCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: string | undefined;
}

/** What the stand-in answers next: a status with a JSON body, a body that is not JSON, or no answer at all. */
export type HostReply = { status: number; body?: unknown; text?: string } | Error;

/** Never a real credential: a made-up value the suites look for in what is sent and in what is reported. */
export const TOKEN = 'made-up-token-0123456789abcdef';

/**
 * A `fetch` that answers from a script, in order, and keeps what it was
 * asked. No suite reaches a real host: a call past the script fails.
 */
export function scriptedHost(replies: HostReply[]): { fetch: typeof fetch; calls: HostCall[] } {
  const calls: HostCall[] = [];
  const queue = [...replies];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? 'GET',
      url: String(input),
      headers: { ...(init?.headers as Record<string, string> | undefined) },
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      redirect: init?.redirect,
    });
    const next = queue.shift();
    if (next === undefined) throw new Error('the suite scripted no further answer');
    if (next instanceof Error) throw next;
    const text = next.text ?? (next.body === undefined ? '' : JSON.stringify(next.body));
    return new Response(text, { status: next.status });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}
