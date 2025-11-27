import { Worker } from 'bullmq';
import { query } from './db.js';
import { NodeOutput, NodeStateMap } from './executionTypes.js';
import { createExecutionRecord, pickFinalOutput } from './executionService.js';
import { resolveValueWithContext } from './expressionParser.js';
import { enqueueWorkflowRun, workflowQueue, workerConnection, WorkflowJobData } from './queue.js';
import { withRetry } from './retry.js';
import { WorkflowExecutor } from './workflowExecutor.js';
import { Workflow } from './workflowSchema.js';

const failExecution = async (executionId: string, error: string) => {
  await query(
    `
      UPDATE executions
      SET status = $1,
          finished_at = COALESCE(finished_at, NOW()),
          error = COALESCE(error, $2)
      WHERE id = $3
    `,
    ['failed', error, executionId],
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
};

const toJsonRecord = (value: unknown): Record<string, unknown> => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return { value };
};

const isTruthyFlag = (value: unknown) => {
  if (value === undefined || value === null) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
    return false;
  }
  if (typeof value === 'number') return value !== 0;
  return false;
};

const valueAtPath = (source: unknown, path?: string): unknown => {
  if (!path) return undefined;
  const parts = path.split('.').filter(Boolean);
  return parts.reduce<unknown>((acc, key) => {
    if (acc === undefined || acc === null) return undefined;
    if (Array.isArray(acc)) {
      const idx = Number(key);
      return Number.isInteger(idx) ? acc[idx] : undefined;
    }
    if (isRecord(acc)) {
      return acc[key];
    }
    return undefined;
  }, source);
};

const collectOutputs = (nodeStates: NodeStateMap) => {
  const entries: Array<[string, NodeOutput]> = [];
  Object.entries(nodeStates ?? {}).forEach(([id, state]) => {
    if (state.output) {
      entries.push([id, state.output as NodeOutput]);
    }
  });
  return new Map<string, NodeOutput>(entries);
};

const valueAcrossOutputs = (outputs: Map<string, NodeOutput>, path?: string, finalOutput?: NodeOutput) => {
  if (!path) return undefined;
  for (const output of outputs.values()) {
    for (const item of output.items ?? []) {
      const value = valueAtPath(item.json, path);
      if (value !== undefined) return value;
    }
  }
  if (finalOutput) {
    const value = valueAtPath(finalOutput.items?.[0]?.json ?? finalOutput, path);
    if (value !== undefined) return value;
  }
  return undefined;
};

const planNextLoopRun = (
  workflow: Workflow,
  nodeStates: NodeStateMap,
  inputData: unknown,
  finishedOk: boolean,
  errorMessage?: string,
  workflowId?: string,
) => {
  const loopNode = workflow.nodes.find((node) => node.type === 'loop');
  if (!loopNode) return undefined;
  const loopLabel = `${workflowId ?? workflow.nodes[0]?.id ?? 'workflow'}:${loopNode.id}`;
  const params = (loopNode.parameters ?? {}) as Record<string, unknown>;
  const continueOnError = params.continueOnError === true;
  if (!finishedOk && !continueOnError) return undefined;
  const maxIterationsValue = params.maxIterations;
  const maxIterations =
    typeof maxIterationsValue === 'number' && Number.isInteger(maxIterationsValue) && maxIterationsValue >= 1
      ? maxIterationsValue
      : 1;
  if (maxIterations <= 1) return undefined;
  const loopInput = isRecord(inputData) && isRecord(inputData.loop) ? (inputData.loop as Record<string, unknown>) : {};
  const iterationValue = loopInput.iteration;
  const iteration =
    typeof iterationValue === 'number' && Number.isInteger(iterationValue) && iterationValue >= 1 ? iterationValue : 1;
  const nextIteration = iteration + 1;
  if (nextIteration > maxIterations) {
    console.log(`Loop ${loopLabel} reached maxIterations (${maxIterations})`);
    return undefined;
  }
  const outputs = collectOutputs(nodeStates);
  const finalOutput = pickFinalOutput(nodeStates);
  const stopFieldValue = params.stopField;
  const stopField = typeof stopFieldValue === 'string' ? stopFieldValue.trim() : '';
  const stopValue = params.stopValue;
  const stopValuesRaw = params.stopValues;
  const stopValues = Array.isArray(stopValuesRaw)
    ? stopValuesRaw.filter(
        (entry) => typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean' || entry === null,
      )
    : undefined;
  const stopTargets = stopValues?.length ? stopValues : stopValue === undefined ? undefined : [stopValue];
  const stopCandidate = valueAcrossOutputs(outputs, stopField, finalOutput);
  const stopExpressionValue = params.stopExpression;
  const stopExpression = typeof stopExpressionValue === 'string' ? stopExpressionValue.trim() : '';
  const stopFieldMatch = stopTargets ? stopTargets.some((entry) => entry === stopCandidate) : false;
  const expressionValue = stopExpression
    ? resolveValueWithContext(stopExpression, {
        getNodeOutput: (nodeId: string) => outputs.get(nodeId),
        getExecutionInput: () => inputData,
      })
    : undefined;
  const stopExpressionMatch = stopExpression ? isTruthyFlag(expressionValue) : false;
  const stopTimeoutValue = params.stopTimeoutSeconds;
  const stopTimeoutMs =
    typeof stopTimeoutValue === 'number' && Number.isFinite(stopTimeoutValue) && stopTimeoutValue > 0
      ? stopTimeoutValue * 1000
      : 0;
  const baseInput = toJsonRecord(inputData);
  const startedAtValue = loopInput.startedAt;
  const startedAt =
    typeof startedAtValue === 'string' && startedAtValue.trim() ? startedAtValue : new Date().toISOString();
  const elapsedMs = Date.now() - new Date(startedAt).getTime();
  const timedOut = stopTimeoutMs > 0 ? elapsedMs >= stopTimeoutMs : false;
  const stopReasons: string[] = [];
  if (stopFieldMatch) stopReasons.push('stopField');
  if (stopExpressionMatch) stopReasons.push('stopExpression');
  if (!finishedOk) stopReasons.push('executionError');
  if (timedOut) stopReasons.push('stopTimeout');
  const modeValue = params.mode;
  const mode = typeof modeValue === 'string' ? modeValue.trim() : 'count';
  if ((mode === 'until' || mode === 'interval') && (stopFieldMatch || stopExpressionMatch || timedOut)) {
    console.log(`Loop ${loopLabel} stop`, { iteration, stopReasons, elapsedMs });
    return undefined;
  }
  const intervalValue = params.intervalMs;
  const intervalMs =
    typeof intervalValue === 'number' && Number.isFinite(intervalValue) && intervalValue >= 0 ? intervalValue : 0;
  const initialDelayValue = params.initialDelayMs;
  const initialDelayMs =
    typeof initialDelayValue === 'number' && Number.isFinite(initialDelayValue) && initialDelayValue >= 0
      ? initialDelayValue
      : 0;
  const delayMs = iteration === 1 && initialDelayMs > 0 ? initialDelayMs : intervalMs;
  const includeOutput = params.includeOutput !== false;
  const nextInput = {
    ...baseInput,
    loop: {
      ...loopInput,
      nodeId: loopNode.id,
      iteration: nextIteration,
      startedAt,
      previousOutput: includeOutput ? finalOutput ?? undefined : undefined,
      previousError: finishedOk ? undefined : errorMessage ?? loopInput.previousError,
    },
  };
  console.log(`Loop ${loopLabel} scheduling iteration ${nextIteration}`, { delayMs, iteration, elapsedMs, stopReasons });
  return { delayMs, input: nextInput };
};

export const workflowWorker = new Worker<WorkflowJobData>(
  workflowQueue.name,
  async (job) => {
    const { executionId, workflowId } = job.data;
    const executionResult = await query(
      'SELECT input_data, node_states FROM executions WHERE id = $1 LIMIT 1',
      [executionId],
    );
    if (!executionResult.rowCount) {
      throw new Error(`Execution ${executionId} not found`);
    }
    const executionRow = executionResult.rows[0] as {
      input_data: unknown;
      node_states: Record<string, unknown> | null;
    };

    const workflowResult = await query('SELECT data FROM workflows WHERE id = $1 LIMIT 1', [workflowId]);
    if (!workflowResult.rowCount) {
      await failExecution(executionId, `Workflow ${workflowId} not found`);
      throw new Error(`Workflow ${workflowId} not found`);
    }

    const workflow = workflowResult.rows[0].data as Workflow;
    const executor = new WorkflowExecutor({
      executionId,
      workflow,
      inputData: executionRow.input_data,
      nodeStates: (executionRow.node_states ?? undefined) as NodeStateMap,
    });

    const scheduleNextLoop = async (finishedOk: boolean, errorMessage?: string) => {
      const plan = planNextLoopRun(
        executor.getWorkflow(),
        executor.getNodeStates(),
        executionRow.input_data,
        finishedOk,
        errorMessage,
        workflowId,
      );
      if (!plan) return;
      const nextExecutionId = await createExecutionRecord(workflowId, executor.getWorkflow(), plan.input);
      await enqueueWorkflowRun({ executionId: nextExecutionId, workflowId }, { delayMs: plan.delayMs });
    };

    try {
      await executor.run();
      await scheduleNextLoop(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await failExecution(executionId, message);
      await scheduleNextLoop(false, message);
      throw err;
    }
  },
  { connection: workerConnection },
);

workflowWorker.on('failed', (job, err) => {
  console.error(`Execution job ${job?.data?.executionId ?? job?.id} failed`, err);
});

workflowWorker.on('error', (err) => {
  console.error('Workflow worker error', err);
});

workflowWorker.on('stalled', async (jobId) => {
  try {
    const job = await withRetry(() => workflowQueue.getJob(jobId));
    const executionId = job?.data?.executionId;
    if (executionId) {
      await failExecution(executionId, 'Execution stalled');
    }
  } catch (err) {
    console.error(`Failed to mark stalled execution ${jobId}`, err);
  }
});
