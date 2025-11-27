import { Workflow } from './workflow';

export type BlockSummary = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  nodes: number;
  connections: number;
  active: boolean;
};

export type BlockPayload = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  workflow: Workflow;
};
