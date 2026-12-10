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
 * stopped at the chain's deadline instead, and a request made outside a chain
 * keeps the library's limit.
 *
 * The deadline is a signal that aborts when the chain's time is up. It travels
 * in async context rather than on the client, because a client is shared by
 * every request of its person and two chains can run on it at once. It is
 * entered on the host side of the isolate bridge, around each call (see
 * `runToolChain`): context entered around the whole chain does not reach the
 * calls, which come back from isolated-vm's callback queue with none.
 */
const deadlines = new AsyncLocalStorage<AbortSignal>();

/** Marks a protocol as already carrying the deadline, so installing twice is free. */
const MARK = Symbol.for('bevel.mcp-core.chainDeadline');

interface RequestConfig {
  timeout?: number;
  signal?: AbortSignal;
}

interface WithAxios {
  _axiosInstance?: {
    interceptors?: { request?: { use?: (onRequest: (config: RequestConfig) => RequestConfig) => unknown } };
  };
}

/** Run `call` as a tool call of a chain whose calls must stop when `deadline` aborts. */
export function withinChainDeadline<T>(deadline: AbortSignal, call: () => T): T {
  return deadlines.run(deadline, call);
}

/**
 * Whether `err`, what a chain's tool call failed with, is its request
 * stopped because `deadline`, the chain's, ran out: a cancelled request,
 * with that deadline gone. Judged by the deadline the caller holds, not by the
 * error's request config: a failure that carried a substituted value is
 * served as a snapshot (`substituted-secrets.ts`), never with the config
 * the request was made with. A request stopped by a signal of its own while
 * the chain still has time keeps its own error.
 */
export function ranOutOfChainTime(err: unknown, deadline: AbortSignal): boolean {
  return deadline.aborted && (err as { code?: unknown } | null)?.code === 'ERR_CANCELED';
}

/**
 * Stop every request a protocol's request client makes for a chain's tool
 * call at its chain's deadline, in place of the library's fixed limit.
 *
 * The deadline is the request's only limit: `timeout` 0 lifts the library's,
 * and the signal stops the request when the chain's time is up, whether it is
 * still connecting or reading a response that keeps arriving. (A `timeout`
 * would not do: once a response has begun, axios reads it as the longest pause
 * between two pieces of it, not as a limit on the whole.) A stopped request is
 * closed, as when any caller goes away.
 *
 * Applied where the request is built: a protocol's own request client
 * (`_axiosInstance`, a field the library does not export a way to configure),
 * through a request interceptor, which is the one step every request of the
 * client passes, redirects included. That client sends every request of the
 * `http` protocol (a tool call and its OAuth token request), and only the OAuth
 * token requests of the `mcp` protocol, whose tool calls go through the MCP SDK
 * and keep their own limits. A protocol without that client, or a future one
 * that renamed it, is left as it is; the loopback test of a call over 30
 * seconds is what notices the latter.
 */
export function installChainDeadline(): void {
  decorateEveryProtocol(MARK, (protocol) => {
    const requests = (protocol as unknown as WithAxios)._axiosInstance?.interceptors?.request;
    if (typeof requests?.use !== 'function') return;
    requests.use((config) => {
      const deadline = deadlines.getStore();
      if (deadline === undefined) return config;
      config.timeout = 0;
      config.signal = config.signal ? AbortSignal.any([config.signal, deadline]) : deadline;
      return config;
    });
  });
}
