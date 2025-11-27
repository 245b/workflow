import { randomUUID } from 'crypto';
import { Workflow } from './workflowSchema.js';

export type BlockTemplate = {
  id: string;
  name: string;
  description: string;
  tags?: string[];
  workflow: Workflow;
};

const templates: BlockTemplate[] = [
  {
    id: 'http-basic',
    name: 'Manual to HTTP',
    description: 'Manual trigger calls a sample API and finishes.',
    tags: ['start', 'http'],
    workflow: {
      active: false,
      settings: {},
      nodes: [
        { id: 'trigger', type: 'trigger', name: 'Start', parameters: {}, position: { x: 0, y: 0 } },
        {
          id: 'http',
          type: 'http',
          name: 'Call sample API',
          parameters: {
            method: 'GET',
            url: 'https://jsonplaceholder.typicode.com/todos/1',
            splitResponseItems: false,
          },
          position: { x: 240, y: 0 },
        },
        { id: 'end', type: 'end', name: 'Finish', parameters: {}, position: { x: 520, y: 0 } },
      ],
      connections: [
        { source: 'trigger', sourceHandle: 'out-1', target: 'http', targetHandle: 'in-1' },
        { source: 'http', sourceHandle: 'out-1', target: 'end', targetHandle: 'in-1' },
      ],
    },
  },
  {
    id: 'webhook-llm',
    name: 'Webhook to LLM',
    description: 'Receive a webhook, plan steps, and summarize with an LLM.',
    tags: ['ai', 'webhook'],
    workflow: {
      active: true,
      settings: {},
      nodes: [
        {
          id: 'webhook',
          type: 'webhook',
          name: 'Incoming webhook',
          parameters: { secret: 'set-me', signatureHeader: 'x-workflowing-signature', timestampHeader: 'x-workflowing-timestamp' },
          position: { x: 0, y: 0 },
        },
        {
          id: 'plan',
          type: 'plan',
          name: 'Extract steps',
          parameters: { title: 'Incoming plan', sourcePath: 'body.text', delimiter: '\n', maxSteps: 8 },
          position: { x: 240, y: 0 },
        },
        {
          id: 'llm',
          type: 'llm',
          name: 'Summarize plan',
          parameters: {
            url: 'https://api.openai.com/v1/chat/completions',
            model: 'gpt-4o-mini',
            prompt: 'Summarize these steps clearly: {{nodes.plan.output.items.0.json.steps}}',
            temperature: 0.4,
            responsePath: 'choices.0.message.content',
          },
          position: { x: 520, y: 0 },
        },
        { id: 'end', type: 'end', name: 'Finish', parameters: {}, position: { x: 780, y: 0 } },
      ],
      connections: [
        { source: 'webhook', sourceHandle: 'out-1', target: 'plan', targetHandle: 'in-1' },
        { source: 'plan', sourceHandle: 'out-1', target: 'llm', targetHandle: 'in-1' },
        { source: 'llm', sourceHandle: 'out-1', target: 'end', targetHandle: 'in-1' },
      ],
    },
  },
  {
    id: 'scheduled-check',
    name: 'Scheduled check',
    description: 'Scheduled polling with HTTP and success/failure branches.',
    tags: ['schedule', 'branching'],
    workflow: {
      active: true,
      settings: {},
      nodes: [
        {
          id: 'schedule',
          type: 'schedule',
          name: 'Every 5 minutes',
          parameters: { cron: '*/5 * * * *' },
          position: { x: 0, y: 0 },
        },
        {
          id: 'http',
          type: 'http',
          name: 'Check endpoint',
          parameters: { method: 'GET', url: 'https://example.com/status', timeoutMs: 8000 },
          position: { x: 240, y: 0 },
        },
        {
          id: 'condition',
          type: 'condition',
          name: 'Status branch',
          parameters: { logic: 'if (input?.status === 200 && input?.ok) { /* ok */ } else { /* retry */ }' },
          position: { x: 520, y: 0 },
        },
        {
          id: 'end-ok',
          type: 'end',
          name: 'Up',
          parameters: {},
          position: { x: 800, y: -80 },
        },
        {
          id: 'end-fail',
          type: 'end',
          name: 'Down',
          parameters: {},
          position: { x: 800, y: 120 },
        },
      ],
      connections: [
        { source: 'schedule', sourceHandle: 'out-1', target: 'http', targetHandle: 'in-1' },
        { source: 'http', sourceHandle: 'out-1', target: 'condition', targetHandle: 'in-1' },
        { source: 'condition', sourceHandle: 'out-branch-1', target: 'end-ok', targetHandle: 'in-1' },
        { source: 'condition', sourceHandle: 'out-branch-2', target: 'end-fail', targetHandle: 'in-1' },
      ],
    },
  },
];

const cloneWorkflow = (workflow: Workflow): Workflow => {
  const idMap = new Map<string, string>();
  const nodes = workflow.nodes.map((node) => {
    const nextId = randomUUID();
    idMap.set(node.id, nextId);
    return { ...node, id: nextId };
  });
  const connections = workflow.connections.map((conn) => ({
    source: idMap.get(conn.source) ?? conn.source,
    sourceHandle: conn.sourceHandle,
    target: idMap.get(conn.target) ?? conn.target,
    targetHandle: conn.targetHandle,
  }));
  return { ...workflow, nodes, connections };
};

export const listBlocks = () =>
  templates.map((item) => ({
    id: item.id,
    name: item.name,
    description: item.description,
    tags: item.tags ?? [],
    nodes: item.workflow.nodes.length,
    connections: item.workflow.connections.length,
    active: item.workflow.active,
  }));

export const buildBlock = (id: string) => {
  const match = templates.find((entry) => entry.id === id);
  if (!match) return undefined;
  const workflow = cloneWorkflow(match.workflow);
  return { id: match.id, name: match.name, description: match.description, tags: match.tags ?? [], workflow };
};
