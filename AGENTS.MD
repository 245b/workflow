## IMPORTANT

- Try to keep things in one function unless composable or reusable
- DO NOT do unnecessary destructuring of variables
- DO NOT use `else` statements unless necessary
- DO NOT use `try`/`catch` if it can be avoided
- AVOID `try`/`catch` where possible
- AVOID `else` statements
- AVOID using `any` type
- AVOID `let` statements
- PREFER single word variable names where possible
- Prefer Node.js built-ins and the project's existing libraries (Fastify, pg, bullmq, node-cron, fetch) over adding new workspace-specific helpers
- At every change in the webapp (frontend or backend), also add the change to the CLI headless command

## Debugging

- You must always test before revealing; start with `node packages/workflow/run.mjs health` to verify API, DB, queue, and env wiring matches the web app.
- Headless workflow wiring from terminal: `node packages/workflow/run.mjs compose --node trigger:"Manual" --node http:"Call API" --node end:"Finish" --connect node-1->node-2 --connect node-2->node-3 --param node-2.url=https://example.com --save --run`. Use `--input` for payloads, `--out` to write JSON, `--save/--run` to mirror the web app, and `tools` to list node types/params.
- To test workflowing's backend in apps/backend, run `npm run dev` (or `npm start` after `npm run build`).
- To test workflowing's frontend in apps/frontend, run `npm run dev` (Vite dev server).

## Tool Calling

- ALWAYS USE PARALLEL TOOLS WHEN APPLICABLE. Here is an example illustrating how to execute 3 parallel file reads in this chat environment:

json
{
"recipient_name": "multi_tool_use.parallel",
"parameters": {
"tool_uses": [
{
"recipient_name": "functions.read",
"parameters": {
"filePath": "path/to/file.tsx"
}
},
{
"recipient_name": "functions.read",
"parameters": {
"filePath": "path/to/file.ts"
}
},
{
"recipient_name": "functions.read",
"parameters": {
"filePath": "path/to/file.md"
}
}
]
}
}
