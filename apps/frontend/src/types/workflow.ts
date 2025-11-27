import type { NodeStatus } from './execution';

export type NodeKind =
  | 'trigger'
  | 'webhook'
  | 'schedule'
  | 'loop'
  | 'action'
  | 'condition'
  | 'http'
  | 'plan'
  | 'llm'
  | 'end';

export type WorkflowNode = {
  id: string;
  type: NodeKind;
  name: string;
  parameters: Record<string, unknown>;
  position: { x: number; y: number };
};

export type WorkflowConnection = {
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
};

export type Workflow = {
  nodes: WorkflowNode[];
  connections: WorkflowConnection[];
  active: boolean;
  settings: Record<string, unknown>;
};

export type WorkflowRecord = {
  id: string;
  name: string;
  workflow: Workflow;
};

export type NodeData = {
  label: string;
  parameters: Record<string, unknown>;
  status?: NodeStatus;
};

export const HANDLE_IN = 'in-1';
export const HANDLE_OUT = 'out-1';
