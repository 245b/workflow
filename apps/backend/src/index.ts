import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import fs from 'fs';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { ZodError } from 'zod';
import { env } from './config.js';
import { checkDatabase, ensureDatabase, query as dbQuery } from './db.js';
import { workflowSchema, Workflow } from './workflowSchema.js';
import { ensureQueueReady, enqueueWorkflowRun, queueHealthcheck } from './queue.js';
import { ExecutionStatus, NodeOutput, NodeStateMap, WorkflowRecordRow } from './executionTypes.js';
import { buildInitialNodeStates, createExecutionRecord, markExecutionFailed, pickFinalOutput } from './executionService.js';
import { refreshSchedules, startScheduler } from './scheduler.js';
import { normalizeWorkflow } from './workflowValidation.js';
import { buildBlock, listBlocks } from './blockLibrary.js';
import './worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDistPath = path.resolve(__dirname, '../../frontend/dist');

const headerValue = (headers: Record<string, unknown>, name: string) => {
  const lower = name.toLowerCase();
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === lower);
  const value = entry?.[1];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
};

const stringifyBody = (body: unknown) => (typeof body === 'string' ? body : JSON.stringify(body ?? {}));

const computeSignature = (secret: string, payload: string, timestamp: string) => {
  const hmac = createHmac('sha256', secret);
  hmac.update(`${timestamp}.${payload}`);
  return `v1=${hmac.digest('hex')}`;
};

const hashPayload = (payload: string) => {
  const hash = createHash('sha256');
  hash.update(payload);
  return hash.digest('hex');
};

const signaturesEqual = (a: string, b: string) => {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
};

const resolveIdempotencyKey = (
  headers: Record<string, unknown>,
  params: Record<string, unknown>,
  signature: string,
  timestamp: string,
  body: string,
) => {
  const headerNameValue = params.idempotencyHeader;
  const headerName =
    typeof headerNameValue === 'string' && headerNameValue.trim() ? headerNameValue.trim() : 'x-workflowing-id';
  const headerKey = headerValue(headers, headerName);
  if (headerKey?.trim()) return headerKey.trim();
  return hashPayload(`${signature}.${timestamp}.${body}`);
};

const findWebhookEvent = async (workflowId: string, nodeId: string, key: string, ttlMs: number) => {
  const cutoff = ttlMs > 0 ? new Date(Date.now() - ttlMs) : undefined;
  const { rows } = await dbQuery<{ execution_id: string; received_at: string }>(
    `
      SELECT execution_id, received_at
      FROM webhook_events
      WHERE workflow_id = $1
        AND node_id = $2
        AND idempotency_key = $3
      LIMIT 1
    `,
    [workflowId, nodeId, key],
  );
  const match = rows[0];
  if (!match) return undefined;
  if (!cutoff) return match.execution_id;
  const received = match.received_at ? new Date(match.received_at) : undefined;
  if (!received) return match.execution_id;
  if (received < cutoff) return undefined;
  return match.execution_id;
};

const purgeExpiredWebhookEvent = async (workflowId: string, nodeId: string, key: string, ttlMs: number) => {
  if (!ttlMs) return;
  const cutoff = new Date(Date.now() - ttlMs).toISOString();
  await dbQuery(
    `
      DELETE FROM webhook_events
      WHERE workflow_id = $1
        AND node_id = $2
        AND idempotency_key = $3
        AND received_at < $4
    `,
    [workflowId, nodeId, key, cutoff],
  );
};

const persistWebhookEvent = async (
  workflowId: string,
  nodeId: string,
  key: string,
  signature: string,
  signatureTs: number,
  payloadHash: string,
  executionId: string,
  ttlMs: number,
) => {
  const insert = await dbQuery<{ execution_id: string }>(
    `
      INSERT INTO webhook_events (workflow_id, node_id, idempotency_key, signature, signature_ts, payload_hash, execution_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT DO NOTHING
      RETURNING execution_id
    `,
    [workflowId, nodeId, key, signature, signatureTs, payloadHash, executionId],
  );
  if (insert.rowCount) return executionId;
  const fallback = await findWebhookEvent(workflowId, nodeId, key, ttlMs);
  return fallback ?? executionId;
};

const selectWebhookNode = (workflow: Workflow, requestedNodeId?: string) => {
  const webhookNodes = workflow.nodes.filter((node) => node.type === 'webhook');
  if (!webhookNodes.length) return undefined;
  if (requestedNodeId) {
    const match = webhookNodes.find((node) => node.id === requestedNodeId);
    if (match) return match;
  }
  if (webhookNodes.length === 1) return webhookNodes[0];
  return undefined;
};

const buildServer = () => {
  const app = Fastify({ logger: true });

  app.register(cors, { origin: true });

  app.get('/health', async () => {
    const [dbOk, queueOk] = await Promise.all([checkDatabase(), queueHealthcheck()]);
    const status = dbOk && queueOk ? 'ok' : 'degraded';
    return { status, database: dbOk, queue: queueOk };
  });

  app.get('/api/blocks', async () => listBlocks());

  app.get('/api/blocks/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const block = buildBlock(id);
    if (!block) {
      reply.code(404);
      return { message: 'Block not found' };
    }
    return block;
  });

  app.get('/workflows', async () => {
    const { rows } = await dbQuery<WorkflowRecordRow & { updated_at: string }>(
      'SELECT id, name, data, updated_at FROM workflows ORDER BY updated_at DESC',
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      workflow: normalizeWorkflow(row.data),
      updatedAt: row.updated_at,
    }));
  });

  app.get('/workflows/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const { rows } = await dbQuery<WorkflowRecordRow>('SELECT id, name, data FROM workflows WHERE id = $1 LIMIT 1', [
      id,
    ]);
    if (!rows.length) {
      reply.code(404);
      return { message: 'Workflow not found' };
    }
    const workflow = normalizeWorkflow(rows[0].data as Workflow);
    return { id: rows[0].id, name: rows[0].name, workflow };
  });

  app.post('/workflows', async (request, reply) => {
    try {
      const body = request.body as { id?: string; name?: string; workflow: unknown; enqueue?: boolean };
      const parsedWorkflow = workflowSchema.parse(body.workflow);
      const workflow = normalizeWorkflow(parsedWorkflow);
      const id = body.id?.trim().length ? body.id : randomUUID();
      const name = body.name?.trim() || 'Untitled workflow';

      const sql = `
        INSERT INTO workflows (id, name, data)
        VALUES ($1, $2, $3)
        ON CONFLICT (id) DO UPDATE
        SET name = EXCLUDED.name,
            data = EXCLUDED.data,
            updated_at = NOW()
        RETURNING id;
      `;

      const { rows } = await dbQuery(sql, [id, name, workflow]);
      if (body.enqueue) {
        const executionId = await createExecutionRecord(rows[0].id, workflow, {});
        try {
          await enqueueWorkflowRun({ executionId, workflowId: rows[0].id });
        } catch (err) {
          await markExecutionFailed(executionId, 'Failed to enqueue execution');
          throw err;
        }
      }
      refreshSchedules().catch((err) => request.log.error('Failed to refresh schedules after save', err));
      return { id: rows[0].id, name, workflow };
    } catch (err) {
      request.log.error(err);
      reply.code(400);
      if (err instanceof ZodError) {
        return { message: 'Invalid workflow payload', issues: err.errors };
      }
      return { message: 'Invalid workflow payload', error: err instanceof Error ? err.message : err };
    }
  });

  app.put('/workflows/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const body = request.body as { name?: string; workflow: unknown };
      const workflow = normalizeWorkflow(workflowSchema.parse(body.workflow));
      const name = body.name?.trim() || 'Untitled workflow';

      const { rowCount } = await dbQuery('UPDATE workflows SET name = $1, data = $2, updated_at = NOW() WHERE id = $3', [name, workflow, id]);
      if (!rowCount) {
        reply.code(404);
        return { message: 'Workflow not found' };
      }
      refreshSchedules().catch((err) => request.log.error('Failed to refresh schedules after update', err));
      return { id, name, workflow };
    } catch (err) {
      request.log.error(err);
      reply.code(400);
      if (err instanceof ZodError) {
        return { message: 'Invalid workflow payload', issues: err.errors };
      }
      return { message: 'Invalid workflow payload', error: err instanceof Error ? err.message : err };
    }
  });

  app.post('/api/workflows/:id/execute', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { input?: unknown };
      const { rows } = await dbQuery<WorkflowRecordRow>(
        'SELECT id, name, data FROM workflows WHERE id = $1 LIMIT 1',
        [id],
      );
      if (!rows.length) {
        reply.code(404);
        return { message: 'Workflow not found' };
      }
      const workflow = normalizeWorkflow(rows[0].data as Workflow);
      const executionId = await createExecutionRecord(id, workflow, body.input ?? {});
      try {
        await enqueueWorkflowRun({ executionId, workflowId: id });
      } catch (err) {
        await markExecutionFailed(executionId, 'Failed to enqueue execution');
        throw err;
      }
      return { executionId, status: 'pending' as ExecutionStatus };
    } catch (err) {
      request.log.error(err);
      reply.code(500);
      return { message: 'Failed to start execution' };
    }
  });

  app.post('/api/triggers/:id/webhook', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const { rows } = await dbQuery<WorkflowRecordRow>(
        'SELECT id, name, data FROM workflows WHERE id = $1 LIMIT 1',
        [id],
      );
      if (!rows.length) {
        reply.code(404);
        return { message: 'Workflow not found' };
      }
      const workflow = normalizeWorkflow(rows[0].data as Workflow);
      if (!workflow.active) {
        reply.code(400);
        return { message: 'Workflow is not active' };
      }
      const query = (request.query ?? {}) as Record<string, unknown>;
      const requestedNodeId =
        (query.nodeId as string | undefined) ??
        (query.node as string | undefined) ??
        (headerValue(request.headers as Record<string, unknown>, 'x-workflowing-node') as string | undefined);
      const webhookNode = selectWebhookNode(workflow, requestedNodeId);
      if (!webhookNode) {
        reply.code(400);
        return { message: 'Webhook node not found; provide nodeId when multiple webhook nodes exist' };
      }
      const params = (webhookNode.parameters ?? {}) as Record<string, unknown>;
      const secret = typeof params.secret === 'string' ? params.secret : '';
      if (!secret.trim()) {
        reply.code(400);
        return { message: 'Webhook secret is not configured' };
      }
      const signatureHeaderName =
        typeof params.signatureHeader === 'string' ? params.signatureHeader : 'x-workflowing-signature';
      const timestampHeaderName =
        typeof params.timestampHeader === 'string' ? params.timestampHeader : 'x-workflowing-timestamp';
      const toleranceSeconds =
        typeof params.toleranceSeconds === 'number' && Number.isFinite(params.toleranceSeconds)
          ? params.toleranceSeconds
          : 300;

      const ttlValue = params.idempotencyTtlSeconds;
      const ttlSeconds =
        typeof ttlValue === 'number' && Number.isFinite(ttlValue) && ttlValue >= 0 ? ttlValue : 3600;
      const ttlMs = ttlSeconds * 1000;
      const maxBytesValue = params.maxBodyBytes;
      const maxBodyBytes =
        typeof maxBytesValue === 'number' && Number.isFinite(maxBytesValue) && maxBytesValue > 0
          ? maxBytesValue
          : 262_144;
      const headersRecord = request.headers as Record<string, unknown>;
      const providedSignature = headerValue(headersRecord, signatureHeaderName);
      if (!providedSignature) {
        reply.code(401);
        return { message: 'Missing webhook signature' };
      }
      const timestampValue = headerValue(headersRecord, timestampHeaderName);
      if (!timestampValue) {
        reply.code(401);
        return { message: 'Missing webhook timestamp' };
      }
      const timestampMs = Number(timestampValue);
      if (!Number.isFinite(timestampMs)) {
        reply.code(401);
        return { message: 'Invalid webhook timestamp' };
      }
      if (toleranceSeconds > 0) {
        const drift = Math.abs(Date.now() - timestampMs);
        if (drift > toleranceSeconds * 1000) {
          reply.code(401);
          return { message: 'Webhook signature timestamp outside tolerance' };
        }
      }

      const bodyString = stringifyBody(request.body ?? {});
      const bodySize = Buffer.byteLength(bodyString, 'utf8');
      if (bodySize > maxBodyBytes) {
        reply.code(413);
        return { message: `Webhook payload exceeds ${maxBodyBytes} bytes` };
      }
      const expectedSignature = computeSignature(secret, bodyString, timestampValue);
      if (!signaturesEqual(providedSignature, expectedSignature)) {
        reply.code(401);
        return { message: 'Invalid webhook signature' };
      }

      const idempotencyKey = resolveIdempotencyKey(headersRecord, params, expectedSignature, timestampValue, bodyString);
      const existingExecutionId = await findWebhookEvent(id, webhookNode.id, idempotencyKey, ttlMs);
      if (existingExecutionId) {
        reply.header(signatureHeaderName, expectedSignature);
        reply.header(timestampHeaderName, timestampValue);
        reply.header('x-workflowing-idempotent', 'true');
        const existingStatusResult = await dbQuery<{ status: ExecutionStatus }>(
          'SELECT status FROM executions WHERE id = $1 LIMIT 1',
          [existingExecutionId],
        );
        const existingStatus = existingStatusResult.rows[0]?.status ?? ('pending' as ExecutionStatus);
        request.log.info(
          { workflowId: id, nodeId: webhookNode.id, idempotencyKey, duplicate: true },
          'Webhook duplicate ignored',
        );
        return { executionId: existingExecutionId, status: existingStatus, duplicate: true, idempotencyKey };
      }

      await purgeExpiredWebhookEvent(id, webhookNode.id, idempotencyKey, ttlMs);
      reply.header(signatureHeaderName, expectedSignature);
      reply.header(timestampHeaderName, timestampValue);
      const payload = {
        body: request.body ?? {},
        headers: request.headers,
        query: request.query ?? {},
        triggeredAt: new Date().toISOString(),
        webhookNodeId: webhookNode.id,
        signature: providedSignature,
        signatureTimestamp: timestampValue,
      };
      const executionId = await createExecutionRecord(id, workflow, payload);
      const payloadHash = hashPayload(bodyString);
      const persistedExecutionId = await persistWebhookEvent(
        id,
        webhookNode.id,
        idempotencyKey,
        expectedSignature,
        timestampMs,
        payloadHash,
        executionId,
        ttlMs,
      );
      try {
        await enqueueWorkflowRun({ executionId: persistedExecutionId, workflowId: id });
      } catch (err) {
        await markExecutionFailed(persistedExecutionId, 'Failed to enqueue execution');
        throw err;
      }
      request.log.info(
        { workflowId: id, nodeId: webhookNode.id, idempotencyKey, executionId: persistedExecutionId },
        'Webhook accepted',
      );
      return { executionId: persistedExecutionId, status: 'pending' as ExecutionStatus, idempotencyKey };
    } catch (err) {
      request.log.error(err);
      reply.code(500);
      return { message: 'Failed to start execution from webhook' };
    }
  });

  app.get('/api/workflows/:id/executions', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const { rows } = await dbQuery(
        `
          SELECT e.id,
                 e.status,
                 e.node_states,
                 e.input_data,
                 e.started_at,
                 e.finished_at,
                 e.error,
                 e.created_at,
                 last_log.output AS last_output
          FROM executions e
          LEFT JOIN LATERAL (
            SELECT output
            FROM execution_logs
            WHERE execution_id = e.id
              AND output IS NOT NULL
            ORDER BY created_at DESC
            LIMIT 1
          ) AS last_log ON TRUE
          WHERE e.workflow_id = $1
          ORDER BY e.created_at DESC
          LIMIT 50
        `,
        [id],
      );

      return rows.map((row) => {
        const nodeStates = row.node_states as NodeStateMap;
        return {
          id: row.id as string,
          workflowId: id,
          status: row.status as ExecutionStatus,
          nodeStates,
          input: row.input_data,
          startedAt: row.started_at,
          finishedAt: row.finished_at,
          error: row.error,
          createdAt: row.created_at,
          finalOutput: (row.last_output as NodeOutput | null) ?? pickFinalOutput(nodeStates),
        };
      });
    } catch (err) {
      request.log.error(err);
      reply.code(500);
      return { message: 'Failed to fetch executions' };
    }
  });

  app.get('/api/executions/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const { rows } = await dbQuery(
        `
          SELECT id, workflow_id, status, node_states, input_data, started_at, finished_at, error
          FROM executions
          WHERE id = $1
          LIMIT 1
        `,
        [id],
      );
      if (!rows.length) {
        reply.code(404);
        return { message: 'Execution not found' };
      }
      const execution = rows[0];
      const { rows: logs } = await dbQuery(
        `
          SELECT id, node_id, status, input, output, started_at, finished_at, error, created_at
          FROM execution_logs
          WHERE execution_id = $1
          ORDER BY created_at ASC
        `,
        [id],
      );
      const nodeStates = execution.node_states as NodeStateMap;
      const responseLogs = logs.map((log) => ({
        id: log.id as string,
        nodeId: log.node_id as string,
        status: log.status as ExecutionStatus,
        input: log.input,
        output: log.output,
        startedAt: log.started_at,
        finishedAt: log.finished_at,
        error: log.error,
      }));

      return {
        id: execution.id,
        workflowId: execution.workflow_id,
        status: execution.status as ExecutionStatus,
        nodeStates,
        input: execution.input_data,
        startedAt: execution.started_at,
        finishedAt: execution.finished_at,
        error: execution.error,
        logs: responseLogs,
        finalOutput: pickFinalOutput(nodeStates, responseLogs),
      };
    } catch (err) {
      request.log.error(err);
      reply.code(500);
      return { message: 'Failed to fetch execution' };
    }
  });

  if (!fs.existsSync(frontendDistPath)) {
    app.log.warn(`Frontend build not found at ${frontendDistPath}, static assets will not be served.`);
    return app;
  }

  app.log.info(`Serving frontend from ${frontendDistPath}`);
  app.register(fastifyStatic, {
    root: frontendDistPath,
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api') || request.url.startsWith('/workflows')) {
      reply.code(404).send({ message: 'Not found' });
      return;
    }
    reply.type('text/html').sendFile('index.html');
  });

  return app;
};

const start = async () => {
  const app = buildServer();
  try {
    await ensureDatabase();
    await ensureQueueReady();
    await app.listen({ port: env.port, host: '0.0.0.0' });
    startScheduler().catch((err) => app.log.error('Failed to start scheduler', err));
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

start();
