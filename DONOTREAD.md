1. Run against real Postgres/Redis to validate queue + scheduler
2. Add: Connection health checks, startup verification, and failure handling around DB/Redis.
3. Where: apps/backend/src/index.ts (startup), db.ts (pool setup), queue.ts/worker.ts (queue/worker creation), scheduler.ts (cron scheduling).
4. What’s wrong now: All DB/Redis interactions assume success; no retries/backoff, no reconnection logic, no migrations beyond inline SQL, and queue/scheduler aren’t exercised against live services.
Add HTTP timeouts/retries and per-node parameter validation
Add:
Timeouts and retry/backoff to HTTP executor; cap response size; configurable headers.
Parameter validation (method/url/headers/body types) and clearer error messages.
Where: apps/backend/src/nodeExecutors.ts (HttpRequestExecutor) and validation helpers; optionally workflowSchema.ts to validate node params up front.
What’s wrong now: HTTP calls can hang forever, no retries, missing URL only throws at runtime, body always JSON-stringified, and no size/time guards.
Support multi-item outputs/loops
Add:
A “map/loop” executor that runs a child branch per item, and a “merge/collect” node to fan-in results.
Expression resolution over arrays (not just first item).
Where: New executors in nodeExecutors.ts; adjust workflowExecutor.ts to handle per-item branching and fan-in; enhance expressionParser.ts to iterate items.
What’s wrong now: Only the first item is effectively used; no fan-out/fan-in semantics; no loop support.
Add auth/signing to webhook triggers
Add: Signature verification (e.g., HMAC header), optional token/Basic auth, IP allowlist, and replay protection via nonce/timestamp.
Where: apps/backend/src/index.ts webhook route (/api/triggers/:id/webhook) and a helper; possibly store secrets per workflow in DB.
What’s wrong now: Webhooks are unauthenticated, no signature checks, no idempotency/replay protection.
Other gaps (beyond the four):

Persistence/state: migrations/seeds, history retention, and graceful handling of DB/Redis outages.
Execution safety: per-node cancellation, rate limits, payload size limits, and sensitive-data redaction in logs.
Observability: structured logs with correlation IDs and per-node metrics; surface errors in UI with retry/re-run.



(1) run against real Postgres/Redis to validate queue + scheduler, (2) add HTTP timeouts/retries and per-node parameter validation, (3) support multi-item outputs/loops, and (4) add auth/signing to webhook triggers.