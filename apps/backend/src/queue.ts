import { Queue } from 'bullmq';
import IORedis, { RedisOptions } from 'ioredis';
import { env } from './config.js';
import { withRetry } from './retry.js';

export type WorkflowJobData = {
  executionId: string;
  workflowId: string;
};

export type WorkflowJobOptions = {
  delayMs?: number;
};

const redisRetry = (attempt: number) => Math.min(200 * attempt, 5000);

const buildRedis = (label: string) => {
  const options: RedisOptions = {
    maxRetriesPerRequest: null,
    retryStrategy: redisRetry,
  };
  const client = new IORedis(env.redisUrl, options);
  client.on('ready', () => console.info(`[redis:${label}] ready`));
  client.on('reconnecting', (delay: number) => console.warn(`[redis:${label}] reconnecting in ${delay}ms`));
  client.on('end', () => console.warn(`[redis:${label}] connection closed`));
  client.on('error', (err) => console.error(`[redis:${label}] error`, err));
  return client;
};

export const queueConnection = buildRedis('queue');
export const workerConnection = buildRedis('worker');

export const workflowQueue = new Queue<WorkflowJobData>('workflow-execution', {
  connection: queueConnection,
});

export const ensureQueueReady = async () => {
  await withRetry(() => queueConnection.ping(), { attempts: 5, baseMs: 200, maxMs: 2000 });
  await withRetry(() => workerConnection.ping(), { attempts: 5, baseMs: 200, maxMs: 2000 });
  await withRetry(() => workflowQueue.waitUntilReady(), { attempts: 5, baseMs: 200, maxMs: 2000 });
};

export const queueHealthcheck = async () => {
  try {
    await ensureQueueReady();
    return true;
  } catch (err) {
    console.error('Queue connectivity check failed', err);
    return false;
  }
};

export const enqueueWorkflowRun = async (job: WorkflowJobData, options?: WorkflowJobOptions) => {
  const delayMs = options?.delayMs ?? 0;
  await withRetry(
    () =>
      workflowQueue.add('run', job, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        delay: delayMs > 0 ? delayMs : undefined,
      }),
    { attempts: 4, baseMs: 250, maxMs: 4000 },
  );
};
