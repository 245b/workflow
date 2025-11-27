import { randomUUID } from 'crypto';
import { query } from './db.js';
import {
  ExecutionStatus,
  NodeStatus,
  NodeOutput,
  NodeOutputItem,
  NodeState,
  NodeStateMap,
} from './executionTypes.js';
import { resolveValueWithContext } from './expressionParser.js';
import { defaultExecutors, NodeExecutor } from './nodeExecutors.js';
import { Workflow, WorkflowConnection, WorkflowNode } from './workflowSchema.js';
import { normalizeWorkflow } from './workflowValidation.js';

type ExecutorOptions = {
  executionId: string;
  workflow: Workflow;
  inputData: unknown;
  nodeStates?: NodeStateMap;
  executors?: NodeExecutor[];
};

const toJsonRecord = (value: unknown): Record<string, unknown> => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return { value };
};

export class WorkflowExecutor {
  private nodeStates: NodeStateMap;
  private nodeOutputs = new Map<string, NodeOutput>();
  private incomingByTarget: Map<string, WorkflowConnection[]>;
  private connections: WorkflowConnection[];
  private activeConnections = new Set<string>();
  private executors: NodeExecutor[];
  private workflow: Workflow;
  private nodeById: Map<string, WorkflowNode>;

  constructor(private options: ExecutorOptions) {
    this.workflow = normalizeWorkflow(options.workflow);
    this.nodeById = new Map(this.workflow.nodes.map((node) => [node.id, node]));
    this.nodeStates =
      options.nodeStates ??
      Object.fromEntries(this.workflow.nodes.map((node) => [node.id, { status: 'pending' as ExecutionStatus }]));
    this.connections = this.workflow.connections;
    this.incomingByTarget = this.buildIncomingMap(this.connections);
    this.executors = options.executors ?? defaultExecutors;
  }

  async run() {
    await this.persistExecution({ status: 'running', startedAt: new Date() });
    const ordered = this.topologicallySortedNodes();

    for (const node of ordered) {
      if (!this.hasActiveInput(node.id)) {
        const skippedAt = new Date();
        this.updateNodeState(node.id, {
          status: 'skipped',
          startedAt: skippedAt.toISOString(),
          finishedAt: skippedAt.toISOString(),
        });
        await this.persistExecution();
        continue;
      }

      const startedAt = new Date();
      const input = this.buildNodeInput(node.id);
      this.updateNodeState(node.id, {
        status: 'running',
        startedAt: startedAt.toISOString(),
        input,
      });
      await this.persistExecution();

      try {
        const output = await this.executeNodeWithItems(node, input);
        this.nodeOutputs.set(node.id, output);
        const finishedAt = new Date();
        this.updateNodeState(node.id, {
          status: 'completed',
          finishedAt: finishedAt.toISOString(),
          output,
        });
        await this.persistExecution();
        await this.logNodeRun(node.id, 'completed', input, output, startedAt, finishedAt);
        this.activateConnectionsFor(node, output);
      } catch (err) {
        const finishedAt = new Date();
        const message = err instanceof Error ? err.message : String(err);
        this.updateNodeState(node.id, {
          status: 'failed',
          finishedAt: finishedAt.toISOString(),
          error: message,
        });
        await this.persistExecution({ status: 'failed', finishedAt, error: message });
        await this.logNodeRun(node.id, 'failed', input, undefined, startedAt, finishedAt, message);
        throw err;
      }
    }

    await this.persistExecution({ status: 'completed', finishedAt: new Date() });
  }

  getWorkflow() {
    return this.workflow;
  }

  getNodeStates() {
    return this.nodeStates;
  }

  getNodeOutputs() {
    return new Map(this.nodeOutputs);
  }

  private async executeNodeWithItems(node: WorkflowNode, input: NodeOutput): Promise<NodeOutput> {
    const executor = this.getExecutor(node);
    const sourceItems = input.items ?? [];
    if (!sourceItems.length) {
      return { items: [] };
    }
    const outputs: NodeOutputItem[] = [];

    const pairs = sourceItems.map((item, index) => ({ item, index }));
    for (const pair of pairs) {
      const parameters = this.resolveParameters(node.parameters ?? {}, pair.item.json, pair.index);
      const result = await executor.execute({
        node,
        input: { items: [pair.item] },
        parameters,
        executionInput: this.options.inputData,
        item: pair.item,
        itemIndex: pair.index,
      });
      const baseScope =
        pair.item.scope ?? (pair.index === undefined ? undefined : ({ itemIndex: pair.index } as const));
      const normalized = result.items.map((item) => ({
        json: { ...toJsonRecord(item.json) },
        scope: item.scope ?? baseScope,
      }));
      outputs.push(...normalized);
    }

    return { items: outputs };
  }

  private buildIncomingMap(connections: WorkflowConnection[]): Map<string, WorkflowConnection[]> {
    const map = new Map<string, WorkflowConnection[]>();
    connections.forEach((conn) => {
      const list = map.get(conn.target) ?? [];
      list.push(conn);
      map.set(conn.target, list);
    });
    return map;
  }

  private buildNodeInput(nodeId: string): NodeOutput {
    const incoming = (this.incomingByTarget.get(nodeId) ?? []).filter((conn) =>
      this.activeConnections.has(this.connectionKey(conn)),
    );
    const items: NodeOutputItem[] = [];
    incoming.forEach((conn) => {
      const output = this.nodeOutputs.get(conn.source);
      if (!output) {
        return;
      }
      const branch = this.branchFromConnection(conn);
      output.items
        .filter((item) => {
          if (!branch) return true;
          const scopeBranch = this.normalizeScopeBranch(item.scope?.branch);
          return scopeBranch === branch;
        })
        .forEach((item) => {
          items.push({ json: { ...toJsonRecord(item.json) }, scope: item.scope });
        });
    });

    if (items.length) {
      return { items };
    }

    if (incoming.length) {
      return { items: [] };
    }

    const base = this.options.inputData;
    if (Array.isArray(base) && base.length) {
      const arrayItems = base.map((entry) => ({ json: toJsonRecord(entry) }));
      return { items: arrayItems };
    }

    return { items: [{ json: toJsonRecord(base ?? {}) }] };
  }

  private topologicallySortedNodes(): WorkflowNode[] {
    const nodes = new Map(this.workflow.nodes.map((node) => [node.id, node]));
    const inDegree = new Map<string, number>();
    nodes.forEach((_, id) => inDegree.set(id, 0));
    this.workflow.connections.forEach((conn) => {
      inDegree.set(conn.target, (inDegree.get(conn.target) ?? 0) + 1);
    });

    const queue = [...inDegree.entries()]
      .filter(([, count]) => count === 0)
      .map(([id]) => id);

    const ordered: WorkflowNode[] = [];
    while (queue.length) {
      const current = queue.shift() as string;
      const node = nodes.get(current);
      if (node) {
        ordered.push(node);
      }

      this.workflow.connections
        .filter((conn) => conn.source === current)
        .forEach((conn) => {
          const nextCount = (inDegree.get(conn.target) ?? 0) - 1;
          inDegree.set(conn.target, nextCount);
          if (nextCount === 0) {
            queue.push(conn.target);
          }
        });
    }

    if (ordered.length !== nodes.size) {
      throw new Error('Workflow graph contains a cycle');
    }

    return ordered;
  }

  private getExecutor(node: WorkflowNode): NodeExecutor {
    const executor = this.executors.find((runner) => runner.supports(node));
    if (!executor) {
      throw new Error(`No executor found for node type ${node.type}`);
    }
    return executor;
  }

  private updateNodeState(nodeId: string, patch: Partial<NodeState>) {
    const current = this.nodeStates[nodeId] ?? { status: 'pending' as NodeStatus };
    this.nodeStates[nodeId] = { ...current, ...patch };
  }

  private connectionKey(conn: WorkflowConnection) {
    return `${conn.source}|${conn.target}|${conn.sourceHandle}|${conn.targetHandle}`;
  }

  private branchFromConnection(conn: WorkflowConnection): string | undefined {
    const source = this.nodeById.get(conn.source);
    if (!source || source.type !== 'condition') return undefined;
    const handle = conn.sourceHandle;
    if (!handle) return undefined;
    if (handle.startsWith('out-branch-')) return handle;
    if (handle.startsWith('out-true')) return 'out-true';
    if (handle.startsWith('out-false')) return 'out-false';
    return undefined;
  }

  private normalizeScopeBranch(branch?: string) {
    if (branch === 'true') return 'out-true';
    if (branch === 'false') return 'out-false';
    return branch;
  }

  private hasActiveInput(nodeId: string): boolean {
    const incoming = this.incomingByTarget.get(nodeId) ?? [];
    if (!incoming.length) return true;
    const activeConnections = incoming.filter((conn) => this.activeConnections.has(this.connectionKey(conn)));
    if (!activeConnections.length) return false;
    return activeConnections.some((conn) => {
      const output = this.nodeOutputs.get(conn.source);
      if (!output) return false;
      const branch = this.branchFromConnection(conn);
      return output.items.some((item) => {
        if (!branch) return true;
        const scopeBranch = this.normalizeScopeBranch(item.scope?.branch);
        return scopeBranch === branch;
      });
    });
  }

  private activateConnectionsFor(node: WorkflowNode, output: NodeOutput) {
    const outgoing = this.connections.filter((conn) => conn.source === node.id);
    if (node.type !== 'condition') {
      outgoing.forEach((conn) => this.activeConnections.add(this.connectionKey(conn)));
      return;
    }

    const branches = new Set<string>();
    output.items.forEach((item) => {
      const scoped = this.normalizeScopeBranch(item.scope?.branch);
      if (scoped) {
        branches.add(scoped);
        return;
      }
      const json = item.json as Record<string, unknown>;
      const passed = json.passed;
      if (typeof passed === 'boolean') {
        branches.add(passed ? 'out-true' : 'out-false');
      }
    });

    outgoing.forEach((conn) => {
      const branch = this.branchFromConnection(conn);
      if (!branch) {
        this.activeConnections.add(this.connectionKey(conn));
        return;
      }
      if (branches.has(branch)) {
        this.activeConnections.add(this.connectionKey(conn));
      }
    });
  }

  private resolveParameters(
    parameters: Record<string, unknown>,
    item?: Record<string, unknown>,
    itemIndex?: number,
  ): Record<string, unknown> {
    return resolveValueWithContext(parameters, {
      getNodeOutput: (nodeId: string) => this.nodeOutputs.get(nodeId),
      getExecutionInput: () => this.options.inputData,
      getItem: () => item,
      getItemIndex: () => itemIndex,
    }) as Record<string, unknown>;
  }

  private async persistExecution(extra?: {
    status?: ExecutionStatus;
    startedAt?: Date;
    finishedAt?: Date;
    error?: string;
  }) {
    await query(
      `
        UPDATE executions
        SET node_states = $1,
            status = COALESCE($2, status),
            started_at = COALESCE($3, started_at),
            finished_at = COALESCE($4, finished_at),
            error = COALESCE($5, error)
        WHERE id = $6
      `,
      [
        this.nodeStates,
        extra?.status ?? null,
        extra?.startedAt ?? null,
        extra?.finishedAt ?? null,
        extra?.error ?? null,
        this.options.executionId,
      ],
    );
  }

  private async logNodeRun(
    nodeId: string,
    status: ExecutionStatus,
    input: NodeOutput,
    output?: NodeOutput,
    startedAt?: Date,
    finishedAt?: Date,
    error?: string,
  ) {
    await query(
      `
        INSERT INTO execution_logs (id, execution_id, node_id, status, input, output, started_at, finished_at, error)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        randomUUID(),
        this.options.executionId,
        nodeId,
        status,
        input,
        output ?? null,
        startedAt ?? null,
        finishedAt ?? null,
        error ?? null,
      ],
    );
  }
}
