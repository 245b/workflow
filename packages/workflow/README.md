# Headless workflow runner

Command-line helper that talks to the same backend APIs as the web app so you can wire and run workflows entirely from a terminal. It uses the validated workflow schema from `apps/backend` to keep behavior 1:1.

## Prerequisites
- Backend running (e.g. `npm run dev:backend` from repo root).
- API base defaults to `http://localhost:3001`. Override with `--api`/`WORKFLOWING_API` or persist via `config set`.

## Quickstart
Save the sample and run it:
```bash
node packages/workflow/run.mjs config set --api http://localhost:3001
node packages/workflow/run.mjs workflow push --file packages/workflow/sample.workflow.json --name "Sample via CLI" --run
```

## Commands
- Workflows: `workflow list`, `workflow pull --workflow <id> [--out flow.json]`, `workflow push --file ./workflow.json [--workflow <id>] [--name "Flow"] [--active|--inactive] [--run] [--input ./payload.json] [--json]` (wrapper files with `{ id, name, workflow }` will reuse their metadata automatically)
- Executions: `run start --workflow <id> [--input '{"foo":1}'] [--no-poll] [--json]`, `execution list --workflow <id> [--json]`, `execution show --execution <id> [--json]`
- Webhook durability: `webhook test --workflow <id> [--node-id webhook-1] [--count 25] [--concurrency 5] [--delay 50] [--input ./payload.json] [--json]` (sends signed, idempotent POSTs to `/api/triggers/:id/webhook`)
- Health: `health check [--workflow <id>] [--run] [--input ./payload.json] [--json]` (verifies DB and queue like the web app, shows env/config wiring, and can fetch/execute the configured workflow to confirm workers)
- Compose: `compose --node trigger:"Manual start" --node http:"Call API" --node llm:"Ask model" --node end:"Finish" --connect node-1->node-2 --connect node-2->node-3 --connect node-3->node-4 --param node-2.url=https://example.com --param node-3.model=gpt-4o-mini --param node-3.prompt="{{nodes.http.output.body}}" --out ./flow.json [--save] [--run] [--json]`
- Nodes: `node add --file flow.json --type http --name "Call API" [--node-id http-2]`, `node add --file flow.json --type llm --name "Chat"`, `node update --file flow.json --node-id http-1 --name "New name"`, `node remove --file flow.json --node-id http-1`, `node connect --file flow.json --from trigger-1 --to http-1 [--source-handle out-1] [--target-handle in-1]`, `node disconnect --file flow.json --from trigger-1 --to http-1`, `node param set --file flow.json --node-id llm-1 --param prompt="{{nodes.http.output.body}}" --param method=POST`, `node param unset --file flow.json --node-id http-1 --key url`
- Tools: `tools` lists node types/parameters (HTTP supports expectJson/expectStatus to catch HTML/parking pages; Webhook adds idempotencyHeader/idempotencyTtlSeconds/maxBodyBytes; Loop supports mode/maxIterations/intervalMs/initialDelayMs/stopField/stopValue/stopValues/stopTimeoutSeconds/stopExpression/includeOutput/continueOnError; Plan supports title/plan/steps/sourcePath/delimiter/maxSteps; LLM supports url/method/model/prompt/system/apiKey/headers/temperature/topP/maxTokens/responsePath/timeoutMs/retries/retryDelayMs/minOutputChars/maxOutputChars/splitChoices/body/messages/usePrompt)
- Config: `config set --api http://localhost:3001 [--token xxx] [--workflow <id>]`, `config get`

Inputs can be inline JSON, a file path, or `-` to read stdin. The CLI polls execution status unless `--no-poll` is provided and prints final output when available. Workflows saved or pulled can include either the raw workflow shape or `{ id, name, workflow }` wrapper for easier diffing, and pushes will reuse that wrapper metadata by default.
