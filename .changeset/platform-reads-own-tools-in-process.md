---
'@bevel-software/platform-core-backend': minor
---

A deployment that builds an agent's tool client in the same process can now read the platform's own tools without sending the server a request to itself. Core services offer:

- `readInternalManualForBearer(bearer)`: what `GET /api/agent/internal/utcp` answers for that bearer. It refuses what that route refuses, by throwing a `BearerRefusedError` with the route's status and words: 401 for a token that is not valid or has run out and for an account that is switched off, 403 for a bearer that is not the in-app agent's internal token.
- `readExternalManualForBearer(bearer)`: what `GET /api/agent/utcp` answers for that bearer, refused the same way where that route refuses.
- `readInternalManual(caller)`: the one reader of the internal tool list, which the route answers with.
- `manualInHand`: the hand-over the hosted MCP endpoint uses to give a manual read in process to a tool client through the `direct-call` protocol. Register a `direct-call` template naming its `callableName` inside `manualInHand.carry(manual, …)`.

Each read for a bearer hands the caller a copy of its own and is held to the 15-second limit of the server's other in-process reads: a stretch the event loop is held for spends one tick of it, however long the stretch, while a loop that keeps turning spends it on the clock; a read that passes it throws a `LoopTimeLimitError`. An outage behind the bearer check (an account or key store that does not answer) is answered as the routes answer it: a `BearerRefusedError` with status 500 and the words `Authentication backend unavailable`, the failure as its `cause`. It is no verdict on the bearer, which stays good for another try. The tool-registry module's entry exports `createInternalManualReader`, the tool-auth module's entry exports `BearerRefusedError`, and the mcp module's entry exports the `ManualInHand` type. Both routes, the hosted MCP endpoint, every tool and the agent guide answer as before.
