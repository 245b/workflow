import { randomUUID } from 'crypto';
import { query } from './db.js';
import { ExecutionStatus, NodeOutput, NodeStateMap } from './executionTypes.js';
import { Workflow } from './workflowSchema.js';

export const buildInitialNodeStates = (workflow: Workflow): NodeStateMap =>
  Object.fromEntries(workflow.nodes.map((node) => [node.id, { status: 'pending' as ExecutionStatus }]));

export const createExecutionRecord = async (workflowId: string, workflow: Workflow, input: unknown) => {
  const executionId = randomUUID();
  const nodeStates = buildInitialNodeStates(workflow);
  await query(
    `
      INSERT INTO executions (id, workflow_id, status, node_states, input_data)
      VALUES ($1, $2, 'pending', $3, $4)
    `,
    [executionId, workflowId, nodeStates, input ?? {}],
  );
  return executionId;
};

export const markExecutionFailed = async (executionId: string, message: string) => {
  await query(
    `
      UPDATE executions
      SET status = 'failed',
          finished_at = COALESCE(finished_at, NOW()),
          error = COALESCE(error, $1)
      WHERE id = $2
    `,
    [message, executionId],
  );
};

export const pickFinalOutput = (nodeStates: NodeStateMap, logs?: Array<{ output?: unknown }>): NodeOutput | undefined => {
  const fromLogs = (logs ?? [])
    .slice()
    .reverse()
    .find((log) => log.output) as { output?: NodeOutput } | undefined;
  if (fromLogs?.output) {
    return fromLogs.output;
  }

  const outputs = Object.values(nodeStates ?? {}).flatMap((state) =>
    state.output ? [state.output as NodeOutput] : [],
  );
  return outputs[outputs.length - 1];
};
