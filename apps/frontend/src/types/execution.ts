export type ExecutionStatus = 'pending' | 'running' | 'completed' | 'failed';
export type NodeStatus = ExecutionStatus | 'skipped';

export type NodeOutputScope = { branch?: 'true' | 'false'; itemIndex?: number };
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

export type ExecutionLog = {
  id: string;
  nodeId: string;
  status: ExecutionStatus;
  input?: unknown;
  output?: NodeOutput;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
};

export type ExecutionDetails = {
  id: string;
  workflowId: string;
  status: ExecutionStatus;
  nodeStates: NodeStateMap;
  input?: unknown;
  startedAt?: string | null;
  finishedAt?: string | null;
  error?: string | null;
  logs: ExecutionLog[];
  finalOutput?: NodeOutput | null;
};

export type ExecutionSummary = {
  id: string;
  workflowId: string;
  status: ExecutionStatus;
  nodeStates: NodeStateMap;
  input?: unknown;
  startedAt?: string | null;
  finishedAt?: string | null;
  error?: string | null;
  createdAt?: string | null;
  finalOutput?: NodeOutput | null;
};
