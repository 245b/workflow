import { Workflow } from './workflowSchema.js';

export type ExecutionStatus = 'pending' | 'running' | 'completed' | 'failed';
export type NodeStatus = ExecutionStatus | 'skipped';

export type NodeOutputScope = { branch?: string; itemIndex?: number };
export type NodeOutputItem = { json: Record<string, unknown>; scope?: NodeOutputScope };
export type NodeOutput = { items: NodeOutputItem[] };

export type NodeState = {
  status: NodeStatus;
  input?: unknown;
  output?: NodeOutput;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
};

export type NodeStateMap = Record<string, NodeState>;

export type ExecutionRow = {
  id: string;
  workflow_id: string;
  status: ExecutionStatus;
  node_states: NodeStateMap;
  input_data: unknown;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
};

export type ExecutionLogRow = {
  id: string;
  execution_id: string;
  node_id: string;
  status: ExecutionStatus;
  input: unknown;
  output: unknown;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
};

export type WorkflowRecordRow = { id: string; name: string; data: Workflow };
