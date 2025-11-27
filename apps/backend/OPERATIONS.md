# Backend Operations

- Migrations now live in `apps/backend/migrations` and are applied automatically on startup; keep new schema changes in numbered `.sql` files.
- Startup blocks on Postgres and Redis readiness via `ensureDatabase` and `ensureQueueReady`, so failures surface early instead of at first request.
- The `/health` endpoint now exercises both Postgres (simple query) and Redis/BullMQ (ping plus queue readiness) to validate live service wiring.
- Queue enqueues and stalled-job lookups retry with backoff; scheduler refresh calls already reuse the same retrying DB client.
