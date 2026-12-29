import type { Server as HttpServer } from 'node:http';

/**
 * How long the server keeps an idle kept-alive connection open: 120 seconds.
 *
 * Node's default is 5 seconds. A reverse proxy keeps its connections to the
 * backend idle for much longer (Traefik 90 s, nginx and AWS ALB 60 s), so
 * between the server's 5 seconds and the proxy's limit the proxy holds a
 * socket the server already closed. The next request it sends there fails
 * with a reset. Whether the proxy sends that request again depends on the
 * proxy and its configuration. HTTP advises against resending a request
 * whose method is not idempotent, such as a POST (every MCP call is one),
 * unless the sender knows it is safe to repeat or was never applied. A
 * request the proxy does not resend reaches the client as a dropped
 * connection or a 502. 120 seconds is longer than the default pools of the
 * proxies above, so with their defaults the proxy lets go first. A proxy
 * configured with a longer idle pool must be set below this value, or the
 * same reset returns.
 */
export const HTTP_KEEP_ALIVE_TIMEOUT_MS = 120_000;

/**
 * How long one request may take to arrive whole: 6 hours.
 *
 * Node's default is 5 minutes, counted from the request's first byte, and it
 * answers 408 and closes the connection when the body is still arriving then
 * (verified 2026-12-29 on Node 22). An upload of a file kept in the object
 * storage may hold many gigabytes: 6 GB takes 80 minutes at 10 Mbit/s. Six
 * hours lets such an upload finish and still ends a request that never does.
 * A reverse proxy in front has a limit of its own for a request's body, which
 * must allow as long (see `docs/configuration.md`, File storage).
 */
export const HTTP_REQUEST_TIMEOUT_MS = 6 * 60 * 60 * 1000;

/**
 * Applies the core's connection timeouts to a listening server and returns
 * it, so a shell can wrap its `app.listen(...)` call.
 *
 * `keepAliveTimeout` and `requestTimeout` are set. Node derives the
 * `Keep-Alive: timeout=` response header from the first, so nothing writes
 * that header by hand. The headers timeout keeps Node's default on purpose:
 * it governs a request in flight, not an idle socket (verified 2026-11-03:
 * the headers timeout does not cut an idle kept-alive connection). Idle
 * sockets are still closed on a stop by the shutdown sequence's
 * `closeAllConnections`.
 */
export function applyHttpServerTimeouts<S extends Pick<HttpServer, 'keepAliveTimeout' | 'requestTimeout'>>(server: S): S {
  server.keepAliveTimeout = HTTP_KEEP_ALIVE_TIMEOUT_MS;
  server.requestTimeout = HTTP_REQUEST_TIMEOUT_MS;
  return server;
}
