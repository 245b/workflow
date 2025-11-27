# CLAUDE.md

This file provides guidance for AI assistants working with the Workflowing codebase.

## Project Overview

Workflowing is a visual workflow automation platform with:
- A **React frontend** using ReactFlow for visual workflow editing
- A **Fastify backend** with PostgreSQL and Redis/BullMQ for workflow execution
- A **CLI tool** for headless workflow management

Workflows consist of typed nodes (triggers, actions, HTTP requests, LLM calls, etc.) connected via edges, executed as directed graphs.

## Directory Structure

```
/
├── apps/
│   ├── backend/           # Fastify API server
│   │   ├── src/
│   │   │   ├── index.ts           # Server entry, routes, webhook handling
│   │   │   ├── nodeExecutors.ts   # Node type implementations
│   │   │   ├── workflowExecutor.ts # Graph traversal & execution
│   │   │   ├── workflowSchema.ts  # Zod validation schemas
│   │   │   ├── worker.ts          # BullMQ job processor
│   │   │   ├── queue.ts           # Redis/BullMQ setup
│   │   │   ├── scheduler.ts       # Cron-based scheduling
│   │   │   ├── db.ts              # PostgreSQL client
│   │   │   ├── config.ts          # Environment configuration
│   │   │   ├── blockLibrary.ts    # Predefined workflow blocks
│   │   │   └── expressionParser.ts # Template expression resolution
│   │   └── db_schema.sql          # Database schema
│   │
│   └── frontend/          # React + Vite application
│       └── src/
│           ├── App.tsx            # Main application component
│           ├── components/        # UI components (NodeInspector, etc.)
│           ├── store/             # Zustand state management
│           ├── types/             # TypeScript type definitions
│           └── lib/               # Utilities (api.ts, layout.ts)
│
└── packages/
    └── workflow/          # Headless CLI tool
        ├── run.mjs        # CLI entry point
        └── README.md      # CLI documentation
```

## Tech Stack

**Backend:**
- Fastify (HTTP server)
- PostgreSQL (persistence via `pg`)
- Redis + BullMQ (job queue)
- node-cron (scheduling)
- Zod (validation)
- OpenAI SDK (LLM nodes)

**Frontend:**
- React 18
- ReactFlow (workflow canvas)
- Zustand (state management)
- Vite (build tool)
- elkjs (auto-layout)

## Development Commands

```bash
# Install dependencies (from repo root)
npm install

# Run backend (development)
npm run dev:backend

# Run frontend (development)
npm run dev:frontend

# Build all workspaces
npm run build

# CLI health check
node packages/workflow/run.mjs health

# CLI workflow compose and run
node packages/workflow/run.mjs compose \
  --node trigger:"Manual" \
  --node http:"Call API" \
  --node end:"Finish" \
  --connect node-1->node-2 \
  --connect node-2->node-3 \
  --param node-2.url=https://example.com \
  --save --run
```

## Environment Variables

Backend expects (defaults shown):
```
PORT=3001
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/workflowing
REDIS_URL=redis://localhost:6379
```

## Node Types

| Type | Purpose |
|------|---------|
| `trigger` | Manual execution start |
| `webhook` | HTTP webhook receiver (signed, idempotent) |
| `schedule` | Cron-based trigger |
| `action` | Merge/transform data |
| `condition` | Boolean branching |
| `http` | HTTP requests with retry/timeout |
| `llm` | LLM API calls (OpenAI compatible) |
| `loop` | Iteration over items |
| `plan` | Step-based planning |
| `end` | Workflow termination |

## Code Conventions

### General Style
- Keep logic in single functions unless genuinely reusable
- Avoid unnecessary destructuring
- Avoid `else` statements when possible
- Avoid `try`/`catch` where possible
- Avoid `any` type
- Prefer `const` over `let`
- Prefer single-word variable names where sensible
- Use Node.js built-ins and existing libraries (Fastify, pg, bullmq, node-cron, fetch)

### Architecture Rules
- When changing frontend or backend, also update the CLI (`packages/workflow/run.mjs`)
- Workflows are validated via Zod schemas in `workflowSchema.ts`
- Node execution happens in `nodeExecutors.ts` with a `NodeExecutor` interface
- Expression templates use `{{nodes.nodeId.output.field}}` syntax

## Key APIs

### Backend Routes
| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | DB + queue health check |
| GET | `/workflows` | List all workflows |
| GET | `/workflows/:id` | Get workflow by ID |
| POST | `/workflows` | Create/update workflow |
| PUT | `/workflows/:id` | Update workflow |
| POST | `/api/workflows/:id/execute` | Start execution |
| GET | `/api/workflows/:id/executions` | List executions |
| GET | `/api/executions/:id` | Get execution details |
| POST | `/api/triggers/:id/webhook` | Webhook trigger endpoint |
| GET | `/api/blocks` | List predefined blocks |

### Database Tables
- `workflows` - Workflow definitions (id, name, data JSONB)
- `executions` - Execution records with status and node states
- `execution_logs` - Per-node execution logs
- `webhook_events` - Idempotency tracking for webhooks

## Testing & Debugging

1. **Health Check First:**
   ```bash
   node packages/workflow/run.mjs health
   ```
   Verifies API, DB, queue, and env wiring.

2. **Headless Workflow Testing:**
   ```bash
   node packages/workflow/run.mjs compose \
     --node trigger:"Manual start" \
     --node http:"Call API" \
     --node end:"Finish" \
     --connect node-1->node-2 \
     --connect node-2->node-3 \
     --param node-2.url=https://jsonplaceholder.typicode.com/todos/1 \
     --run
   ```

3. **Push Existing Workflow:**
   ```bash
   node packages/workflow/run.mjs workflow push \
     --file packages/workflow/sample.workflow.json \
     --name "Sample via CLI" \
     --run
   ```

## Known Limitations (from Readme.md)

These are MVP gaps requiring attention for production viability:
- Action node only merges static params; no data transformation
- Condition only checks resolved booleans
- HTTP executor lacks timeout/retry, hangs on slow endpoints
- Expression parser reads only first item of prior node outputs
- End node has no aggregation or multi-branch merging
- Full pipeline depends on Postgres + Redis being available

## Workflow Data Structure

```typescript
type Workflow = {
  nodes: WorkflowNode[];
  connections: WorkflowConnection[];
  active: boolean;
  settings: Record<string, unknown>;
};

type WorkflowNode = {
  id: string;
  type: NodeKind;
  name: string;
  parameters: Record<string, unknown>;
  position: { x: number; y: number };
};

type WorkflowConnection = {
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
};
```

## File Naming Conventions

- TypeScript files use `.ts` / `.tsx` extensions
- Backend uses ES modules (`type: "module"` in package.json)
- Frontend uses Vite with React plugin
- Config files: `tsconfig.json`, `vite.config.ts`

## Adding New Node Types

1. Add type to `NodeKind` in `apps/frontend/src/types/workflow.ts`
2. Add validation in `apps/backend/src/workflowSchema.ts`
3. Implement executor in `apps/backend/src/nodeExecutors.ts`:
   ```typescript
   const myNodeExecutor: NodeExecutor = {
     supports: (node) => node.type === 'mytype',
     execute: async (ctx) => {
       // Return NodeOutput array
       return [{ json: { result: 'data' } }];
     },
   };
   ```
4. Add to `defaultExecutors` array
5. Update CLI tools list in `packages/workflow/run.mjs`
