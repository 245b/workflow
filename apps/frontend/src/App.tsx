import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactFlow, { Background, Connection, Controls, MiniMap, Node, NodeTypes, Panel, useReactFlow } from 'reactflow';
import ActionNode from './components/nodes/ActionNode';
import ConditionNode from './components/nodes/ConditionNode';
import EndNode from './components/nodes/EndNode';
import HttpNode from './components/nodes/HttpNode';
import LlmNode from './components/nodes/LlmNode';
import ScheduleNode from './components/nodes/ScheduleNode';
import LoopNode from './components/nodes/LoopNode';
import PlanNode from './components/nodes/PlanNode';
import TriggerNode from './components/nodes/TriggerNode';
import WebhookNode from './components/nodes/WebhookNode';
import NodeInspector from './components/NodeInspector';
import { API_URL } from './lib/api';
import { layoutWithElk } from './lib/layout';
import { useExecutionStore } from './store/useExecutionStore';
import { useWorkflowStore } from './store/useWorkflowStore';
import { BlockPayload, BlockSummary } from './types/blocks';
import { HANDLE_IN, HANDLE_OUT, NodeData, NodeKind } from './types/workflow';

const nodeTypes: NodeTypes<NodeData> = {
  trigger: TriggerNode,
  webhook: WebhookNode,
  schedule: ScheduleNode,
  loop: LoopNode,
  action: ActionNode,
  condition: ConditionNode,
  http: HttpNode,
  plan: PlanNode,
  llm: LlmNode,
  end: EndNode,
};

const nodePalette: Array<{ label: string; type: NodeKind; description: string }> = [
  { label: 'Trigger', type: 'trigger', description: 'Manual start from the Run button' },
  { label: 'Webhook', type: 'webhook', description: 'External POST to /api/triggers/:id/webhook' },
  { label: 'Schedule', type: 'schedule', description: 'Cron-based recurring trigger' },
  { label: 'Loop', type: 'loop', description: 'Repeat runs until done or a max count' },
  { label: 'Action', type: 'action', description: 'Transform or merge data' },
  { label: 'HTTP', type: 'http', description: 'Call external APIs with method/url/body' },
  { label: 'Plan', type: 'plan', description: 'Summarize or split LLM text into steps' },
  { label: 'LLM', type: 'llm', description: 'Call AI models via any HTTP API' },
  { label: 'Condition', type: 'condition', description: 'Generate branches from if/else code' },
  { label: 'End', type: 'end', description: 'Terminal step' },
];

const App = () => {
  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const { project, fitView } = useReactFlow();
  const {
    nodes,
    edges,
    onNodesChange,
    onEdgesChange,
    onConnect,
    addNode,
    setNodes,
    active,
    setActive,
    saveWorkflow,
    loadWorkflow,
    loadLatest,
    workflowId,
    isLoading,
    isSaving,
    error,
    deleteNodes,
    updateNodeData,
  } = useWorkflowStore();
  const { current: execution, history, startExecution, fetchExecution, fetchHistory } = useExecutionStore();

  const [selectedNodeId, setSelectedNodeId] = useState<string | undefined>();
  const [status, setStatus] = useState<string | undefined>();
  const [isRunning, setIsRunning] = useState(false);
  const [blocks, setBlocks] = useState<BlockSummary[]>([]);
  const [blocksLoading, setBlocksLoading] = useState(false);
  const [blocksError, setBlocksError] = useState<string | undefined>();
  const pollIntervalRef = useRef<number | undefined>();

  useEffect(() => {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('workflowId') : undefined;
    if (stored) {
      loadWorkflow(stored).catch((err) => setStatus(err instanceof Error ? err.message : 'Unable to load workflow'));
      return;
    }
    loadLatest().catch((err) => setStatus(err instanceof Error ? err.message : 'Unable to load workflow'));
  }, [loadLatest, loadWorkflow]);

  useEffect(() => {
    if (workflowId) {
      fetchHistory(workflowId);
    }
  }, [workflowId, fetchHistory]);

  const loadBlocks = useCallback(async () => {
    setBlocksLoading(true);
    setBlocksError(undefined);
    return fetch(`${API_URL}/api/blocks`)
      .then((response) => {
        if (response.ok) return response.json() as Promise<BlockSummary[]>;
        return response.text().then((text) => {
          throw new Error(text || 'Unable to load blocks');
        });
      })
      .then((data) => setBlocks(data))
      .catch((err) => setBlocksError(err instanceof Error ? err.message : 'Unable to load blocks'))
      .finally(() => setBlocksLoading(false));
  }, []);

  useEffect(() => {
    loadBlocks();
  }, [loadBlocks]);

  useEffect(() => {
    if (nodes.length) {
      const timeout = setTimeout(() => fitView({ padding: 0.15, duration: 300 }), 150);
      return () => clearTimeout(timeout);
    }
  }, [nodes.length, fitView]);

  useEffect(() => {
    if (!execution) return;
    if (execution.status === 'running' || execution.status === 'pending') {
      setIsRunning(true);
    }
    if (execution.status === 'completed' || execution.status === 'failed') {
      setIsRunning(false);
    }
  }, [execution]);

  useEffect(() => {
    return () => {
      if (pollIntervalRef.current) {
        window.clearInterval(pollIntervalRef.current);
      }
    };
  }, []);

  const onDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  }, []);

  const onDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      const type = event.dataTransfer.getData('application/reactflow') as NodeKind;
      if (!type) return;
      const id = crypto.randomUUID();
      const position = (() => {
        const bounds = reactFlowWrapper.current?.getBoundingClientRect();
        return project({
          x: event.clientX - (bounds?.left ?? 0),
          y: event.clientY - (bounds?.top ?? 0),
        });
      })();

      const initialParameters: Record<string, unknown> = {};
      if (type === 'schedule') {
        initialParameters.cron = '*/5 * * * *';
      }
      if (type === 'http') {
        initialParameters.method = 'GET';
        initialParameters.url = 'https://example.com';
      }
      if (type === 'llm') {
        initialParameters.url = 'https://api.openai.com/v1/chat/completions';
        initialParameters.model = 'gpt-4o-mini';
        initialParameters.prompt = 'Say hello';
        initialParameters.temperature = 0.7;
        initialParameters.responsePath = 'choices.0.message.content';
      }
      if (type === 'plan') {
        initialParameters.title = 'Plan';
        initialParameters.sourcePath = 'text';
        initialParameters.delimiter = '\n';
        initialParameters.maxSteps = 8;
      }
      if (type === 'loop') {
        initialParameters.mode = 'until';
        initialParameters.maxIterations = 5;
        initialParameters.intervalMs = 5000;
        initialParameters.stopField = 'body.status';
        initialParameters.stopValue = 'done';
        initialParameters.includeOutput = true;
      }

      addNode({
        id,
        type,
        position,
        data: { label: `${type} node`, parameters: initialParameters },
      });
      setSelectedNodeId(id);
    },
    [addNode, project],
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.sourceHandle) connection.sourceHandle = HANDLE_OUT;
      if (!connection.targetHandle) connection.targetHandle = HANDLE_IN;
      onConnect(connection);
    },
    [onConnect],
  );

  const isValidConnection = useCallback((connection: Connection) => {
    if (!connection.sourceHandle || !connection.targetHandle) return false;
    if (connection.source === connection.target) return false;
    return connection.sourceHandle.startsWith('out') && connection.targetHandle.startsWith('in');
  }, []);

  const startPollingExecution = useCallback(
    (executionId: string) => {
      if (pollIntervalRef.current) {
        window.clearInterval(pollIntervalRef.current);
      }
      pollIntervalRef.current = window.setInterval(async () => {
        const latest = await fetchExecution(executionId);
        if (!latest) return;
        if (latest.status === 'completed' || latest.status === 'failed') {
          if (pollIntervalRef.current) {
            window.clearInterval(pollIntervalRef.current);
            pollIntervalRef.current = undefined;
          }
          setIsRunning(false);
          setStatus(latest.status === 'completed' ? 'Execution completed' : latest.error ?? 'Execution failed');
          await fetchHistory(latest.workflowId);
        }
      }, 1200);
    },
    [fetchExecution, fetchHistory],
  );

  const handleSave = useCallback(async () => {
    setStatus('Saving...');
    try {
      const id = await saveWorkflow();
      setStatus(`Saved workflow ${id}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Failed to save');
    }
  }, [saveWorkflow]);

  const handleAutoLayout = useCallback(async () => {
    setStatus('Applying layout...');
    const layoutedNodes = await layoutWithElk(nodes, edges);
    setNodes(layoutedNodes);
    setStatus('Layout updated');
  }, [edges, nodes, setNodes]);

  const handleLoadLatest = useCallback(async () => {
    setStatus('Loading latest workflow...');
    await loadLatest();
    setStatus('Loaded latest workflow');
  }, [loadLatest]);

  const handleRun = useCallback(async () => {
    try {
      setStatus('Saving before run...');
      const id = await saveWorkflow();
      setStatus('Starting execution...');
      const executionId = await startExecution(id);
      setIsRunning(true);
      setStatus(`Execution ${executionId} started`);
      await fetchExecution(executionId);
      startPollingExecution(executionId);
      await fetchHistory(id);
    } catch (err) {
      setIsRunning(false);
      setStatus(err instanceof Error ? err.message : 'Failed to start execution');
    }
  }, [fetchExecution, fetchHistory, saveWorkflow, startExecution, startPollingExecution]);

  const handleAddBlock = useCallback(
    async (id: string) => {
      setStatus('Loading block...');
      return fetch(`${API_URL}/api/blocks/${id}`)
        .then((response) => {
          if (response.ok) return response.json() as Promise<BlockPayload>;
          return response.text().then((text) => {
            throw new Error(text || 'Block not found');
          });
        })
        .then((payload) => {
          const offsetX = nodes.length ? Math.max(...nodes.map((node) => node.position.x)) + 200 : 0;
          const offsetY = nodes.length ? Math.max(...nodes.map((node) => node.position.y)) + 120 : 0;
          const blockNodes = payload.workflow.nodes.map((node) => ({
            id: node.id,
            type: node.type,
            position: { x: node.position.x + offsetX, y: node.position.y + offsetY },
            data: { label: node.name, parameters: node.parameters ?? {} },
          }));
          const blockEdges = payload.workflow.connections.map((conn) => ({
            id: `${conn.source}-${conn.target}-${crypto.randomUUID()}`,
            source: conn.source,
            target: conn.target,
            sourceHandle: conn.sourceHandle ?? HANDLE_OUT,
            targetHandle: conn.targetHandle ?? HANDLE_IN,
            type: 'default' as const,
          }));
          setNodes([...nodes, ...blockNodes]);
          setEdges([...edges, ...blockEdges]);
          if (!nodes.length) setActive(payload.workflow.active);
          setStatus(`Added block ${payload.name}`);
        })
        .catch((err) => setStatus(err instanceof Error ? err.message : 'Failed to add block'));
    },
    [edges, nodes, setActive, setEdges, setNodes],
  );

  const blockButtons = useMemo(
    () =>
      blocks.map((item) => (
        <button
          key={item.id}
          className="block-card"
          onClick={() => handleAddBlock(item.id)}
          disabled={isSaving || isRunning}
        >
          <div className="block-title">{item.name}</div>
          <div className="block-description">{item.description}</div>
          <div className="block-meta">
            {item.nodes} nodes / {item.connections} links
          </div>
        </button>
      )),
    [blocks, handleAddBlock, isRunning, isSaving],
  );

  const paletteButtons = useMemo(
    () =>
      nodePalette.map((item) => (
        <div
          key={item.type}
          className="palette-item"
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData('application/reactflow', item.type);
            event.dataTransfer.effectAllowed = 'move';
          }}
        >
          <div className="palette-title">{item.label}</div>
          <div className="palette-description">{item.description}</div>
        </div>
      )),
    [],
  );

  const selectedNode = useMemo(() => nodes.find((node) => node.id === selectedNodeId), [nodes, selectedNodeId]);

  const handleSelectionChange = useCallback(({ nodes: selectedNodes }: { nodes: Node<NodeData>[] }) => {
    setSelectedNodeId(selectedNodes[0]?.id);
  }, []);

  const handleNodesDelete = useCallback(
    (deleted: Node<NodeData>[]) => {
      if (deleted.some((node) => node.id === selectedNodeId)) {
        setSelectedNodeId(undefined);
      }
    },
    [selectedNodeId],
  );

  const handleNodeUpdate = useCallback(
    (id: string, payload: { label: string; parameters: Record<string, unknown> }) => {
      updateNodeData(id, payload);
    },
    [updateNodeData],
  );

  const handleNodeDelete = useCallback(
    (id: string) => {
      deleteNodes([id]);
      setSelectedNodeId((current) => (current === id ? undefined : current));
    },
    [deleteNodes],
  );

  const nodesWithStatus = useMemo(() => {
    if (!execution) return nodes;
    const nodeStates = execution.nodeStates ?? {};
    return nodes.map((node) => ({
      ...node,
      data: { ...node.data, status: nodeStates[node.id]?.status ?? 'pending' },
    }));
  }, [execution, nodes]);

  const finalOutput = useMemo(() => {
    if (!execution) return undefined;
    if (execution.finalOutput) return execution.finalOutput;
    const logWithOutput = [...(execution.logs ?? [])].reverse().find((log) => log.output);
    return logWithOutput?.output;
  }, [execution]);

  const recentHistory = useMemo(() => history.slice(0, 4), [history]);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="logo">Workflowing</div>
        <div className="sidebar-section">
          <div className="sidebar-title">Blocks</div>
          {blocksLoading && <div className="meta">Loading blocks...</div>}
          {!blocksLoading && blockButtons.length > 0 && <div className="block-list">{blockButtons}</div>}
          {blocksError && <div className="meta error">{blocksError}</div>}
          {!blocksLoading && !blocksError && blockButtons.length === 0 && (
            <div className="meta">No preset blocks available</div>
          )}
        </div>
        <div className="sidebar-section">
          <div className="sidebar-title">Nodes</div>
          <div className="palette">{paletteButtons}</div>
        </div>
        <div className="sidebar-section">
        <div className="sidebar-title">Controls</div>
        <button className="primary" onClick={handleSave} disabled={isSaving}>
          {isSaving ? 'Saving...' : 'Save'}
        </button>
        <button onClick={handleAutoLayout}>Auto layout</button>
        <button onClick={handleLoadLatest}>Load latest</button>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={active}
            onChange={(event) => setActive(event.target.checked)}
          />
          <span>Active (schedules/webhooks)</span>
        </label>
        {workflowId && <div className="meta">ID: {workflowId}</div>}
        {status && <div className="meta">{status}</div>}
        {error && <div className="meta error">{error}</div>}
      </div>
      <div className="sidebar-section">
        <div className="sidebar-title">Execution</div>
        <button className="primary" onClick={handleRun} disabled={isSaving || isRunning || nodes.length === 0}>
          {isRunning ? 'Running...' : 'Run'}
        </button>
        {execution && (
          <div className={`status-pill status-${execution.status}`}>
            <span className="status-dot" />
            <span className="status-text">{execution.status}</span>
          </div>
        )}
        {execution?.id && <div className="meta">Run ID: {execution.id}</div>}
        {execution?.error && <div className="meta error">Error: {execution.error}</div>}
        <div className="output-panel">
          <div className="output-title">Final output</div>
          <pre className="output-body">
            {finalOutput ? JSON.stringify(finalOutput, null, 2) : 'Awaiting run...'}
          </pre>
        </div>
        {recentHistory.length > 0 && (
          <div className="history">
            <div className="history-title">Recent runs</div>
            {recentHistory.map((item) => (
              <div key={item.id} className="history-row">
                <span className={`status-dot status-${item.status}`} />
                <span className="history-id">{item.id.slice(0, 8)}</span>
                <span className="history-status">{item.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="sidebar-section">
        <NodeInspector
          node={selectedNode}
          workflowId={workflowId}
          onUpdate={handleNodeUpdate}
          onDelete={handleNodeDelete}
        />
      </div>
      </aside>
      <main className="canvas" ref={reactFlowWrapper} onDrop={onDrop} onDragOver={onDragOver}>
        <ReactFlow
          nodeTypes={nodeTypes}
          nodes={nodesWithStatus}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={handleConnect}
          fitView
          isValidConnection={isValidConnection}
          proOptions={{ hideAttribution: true }}
          connectionMode="loose"
          onSelectionChange={handleSelectionChange}
          onNodesDelete={handleNodesDelete}
          deleteKeyCode={['Delete', 'Backspace']}
        >
          <Background gap={12} size={1} />
          <MiniMap />
          <Controls />
          <Panel position="top-right" className="status-panel">
            {isLoading ? 'Loading...' : execution ? `Run: ${execution.status}` : 'Ready'}
          </Panel>
        </ReactFlow>
      </main>
    </div>
  );
};

export default App;
