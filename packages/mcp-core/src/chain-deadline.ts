import { AsyncLocalStorage } from 'node:async_hooks';
import { decorateEveryProtocol } from './every-protocol.js';

/**
 * The deadline of the chain a tool call belongs to, carried from the chain
 * runner to the HTTP request that makes the call.
 *
 * `call_tool_chain` takes a `timeout` of up to two minutes, but the UTCP http
 * protocol sends every request with its client's fixed 30-second limit: the
 * request would take a per-call limit from the call template, and the template
 * schema drops one. So a slow call inside a long chain was cut at 30 seconds
 * whatever the chain allowed. Here, a request made for a chain's tool call is
 * given the time the chain has left instead, and a request made outside a chain
 * keeps the library's limit.
 *
 * The deadline travels in async context rather than on the client, because a
 * client is shared by every request of its person and two chains can run on it
 * at once. It is entered on the host side of the isolate bridge, around each
 * call (see `runToolChain`): context entered around the whole chain does not
 * reach the calls, which come back from isolated-vm's callback queue with none.
 */
const deadlines = new AsyncLocalStorage<number>();

/**
 * The request configs a chain deadline was applied to. A timeout is the
 * chain's only when its request was one of these: a tool that makes requests
 * of its own, with limits of its own, keeps its own error.
 */
const bounded = new WeakSet<object>();

/** Marks a protocol as already carrying the deadline, so installing twice is free. */
const MARK = Symbol.for('bevel.mcp-core.chainDeadline');

/** The axios codes for a request stopped at its `timeout`. */
const TIMEOUT_CODES = new Set(['ECONNABORTED', 'ETIMEDOUT']);

interface RequestConfig {
  timeout?: number;
}

interface WithAxios {
  _axiosInstance?: {
    interceptors?: { request?: { use?: (onRequest: (config: RequestConfig) => RequestConfig) => unknown } };
  };
}

/** Run `call` as a tool call of a chain whose calls must end by `deadline` (epoch ms). */
export function withinChainDeadline<T>(deadline: number, call: () => T): T {
  return deadlines.run(deadline, call);
}

/** Whether `err` is a request of a chain's tool call stopped because the chain's time ran out. */
export function ranOutOfChainTime(err: unknown): boolean {
  const e = err as { code?: unknown; config?: unknown } | null;
  return (
    typeof e?.code === 'string' &&
    TIMEOUT_CODES.has(e.code) &&
    typeof e.config === 'object' &&
    e.config !== null &&
    bounded.has(e.config)
  );
}

/**
 * Give every HTTP request made for a chain's tool call the time its chain has
 * left, in place of the library's fixed limit.
 *
 * Applied where the request is built: the http protocol's own request client
 * (`_axiosInstance`, a field the library does not export a way to configure),
 * through a request interceptor, which is the one step every request of the
 * protocol passes, redirects included. A protocol without that client (an `mcp`
 * or `text` protocol, or a future http protocol that renamed it) is left as it
 * is; the loopback test of a call over 30 seconds is what notices the latter.
 */
export function installChainDeadline(): void {
  decorateEveryProtocol(MARK, (protocol) => {
    const requests = (protocol as unknown as WithAxios)._axiosInstance?.interceptors?.request;
    if (typeof requests?.use !== 'function') return;
    requests.use((config) => {
      const deadline = deadlines.getStore();
      if (deadline === undefined) return config;
      // At least 1 ms: axios reads 0 as "no limit at all".
      config.timeout = Math.max(1, deadline - Date.now());
      bounded.add(config);
      return config;
    });
  });
}
