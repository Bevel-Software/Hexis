---
"@bevel-software/platform-core-backend": minor
---

An idle kept-alive connection outlives a reverse proxy's pool: `applyHttpServerTimeouts(server)` sets the server's `keepAliveTimeout` to `HTTP_KEEP_ALIVE_TIMEOUT_MS` (120 seconds, up from Node's 5), so responses advertise `Keep-Alive: timeout=120`. A proxy whose idle pool is shorter than that (the defaults of Traefik 90 s, nginx and AWS ALB 60 s) now lets go of an idle connection before the server's idle timeout closes it. A proxy set to keep idle connections longer must be set below 120 seconds, or the reset returns. This covers idle expiry only: a connection the server closes for another reason, a shutdown among them, can still fail under the proxy. A shell calls it on the server its `app.listen` returns; `apps/server` does at both boot shapes. The headers and request timeouts keep Node's defaults.
