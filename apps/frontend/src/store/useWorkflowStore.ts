import { create } from 'zustand';
import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  Connection,
  Edge,
  EdgeChange,
  Node,
  NodeChange,
} from 'reactflow';
import { API_URL } from '../lib/api';
import { HANDLE_IN, HANDLE_OUT, NodeData, NodeKind, Workflow, WorkflowRecord } from '../types/workflow';

type WorkflowState = {
  nodes: Node<NodeData>[];
  edges: Edge[];
  active: boolean;
  settings: Record<string, unknown>;
  workflowId?: string;
  isLoading: boolean;
  isSaving: boolean;
  error?: string;
  setNodes: (nodes: Node<NodeData>[]) => void;
  setEdges: (edges: Edge[]) => void;
  addNode: (node: Node<NodeData>) => void;
  deleteNodes: (ids: string[]) => void;
  updateNodeData: (id: string, data: Partial<NodeData>) => void;
  onNodesChange: (changes: NodeChange[]) => void;
  onEdgesChange: (changes: EdgeChange[]) => void;
  onConnect: (connection: Connection) => void;
  setActive: (active: boolean) => void;
  setSettings: (settings: Record<string, unknown>) => void;
  setWorkflowId: (id?: string) => void;
  saveWorkflow: () => Promise<string>;
  loadWorkflow: (id: string) => Promise<void>;
  loadLatest: () => Promise<void>;
  reset: () => void;
};

const toMessage = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

const readJson = async <T>(response: Response, fallback?: string) => {
  if (response.ok) return (await response.json()) as T;
  const text = await response.text();
  const message = text || fallback || 'Request failed';
  throw new Error(message);
};

const rememberWorkflowId = (id: string) => {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem('workflowId', id);
};

const toWorkflowPayload = (state: WorkflowState): Workflow => ({
  nodes: state.nodes.map((node) => ({
    id: node.id,
    type: node.type as NodeKind,
    name: node.data?.label ?? node.type ?? 'node',
    parameters: node.data?.parameters ?? {},
    position: node.position,
  })),
  connections: state.edges.map((edge) => ({
    source: edge.source,
    sourceHandle: edge.sourceHandle ?? HANDLE_OUT,
    target: edge.target,
    targetHandle: edge.targetHandle ?? HANDLE_IN,
  })),
  active: state.active,
  settings: state.settings ?? {},
});

const toReactFlowState = (workflow: Workflow) => {
  const nodes: Node<NodeData>[] = workflow.nodes.map((node) => ({
    id: node.id,
    type: node.type,
    position: node.position,
    data: {
      label: node.name,
      parameters: node.parameters ?? {},
    },
  }));

  const edges: Edge[] = workflow.connections.map((conn) => ({
    id: `${conn.source}-${conn.target}-${conn.sourceHandle}-${conn.targetHandle}`,
    source: conn.source,
    target: conn.target,
    sourceHandle: conn.sourceHandle,
    targetHandle: conn.targetHandle,
    type: 'default',
  }));

  return { nodes, edges };
};

export const useWorkflowStore = create<WorkflowState>((set, get) => ({
  nodes: [],
  edges: [],
  active: false,
  settings: {},
  workflowId: undefined,
  isLoading: false,
  isSaving: false,
  error: undefined,
  setNodes: (nodes) => set({ nodes }),
  setEdges: (edges) => set({ edges }),
  addNode: (node) => set((state) => ({ nodes: [...state.nodes, node] })),
  deleteNodes: (ids) =>
    set((state) => ({
      nodes: state.nodes.filter((node) => !ids.includes(node.id)),
      edges: state.edges.filter((edge) => !ids.includes(edge.source) && !ids.includes(edge.target)),
    })),
  updateNodeData: (id, data) =>
    set((state) => ({
      nodes: state.nodes.map((node) => {
        if (node.id !== id) return node;
        const nextLabel = data.label ?? node.data?.label ?? node.type ?? 'node';
        const nextParameters = data.parameters ?? node.data?.parameters ?? {};
        return {
          ...node,
          data: {
            label: nextLabel,
            parameters: nextParameters,
          },
        };
      }),
    })),
  onNodesChange: (changes) =>
    set((state) => {
      const removedIds = changes.filter((change) => change.type === 'remove').map((change) => change.id);
      return {
        nodes: applyNodeChanges(changes, state.nodes),
        edges: removedIds.length
          ? state.edges.filter((edge) => !removedIds.includes(edge.source) && !removedIds.includes(edge.target))
          : state.edges,
      };
    }),
  onEdgesChange: (changes) => set((state) => ({ edges: applyEdgeChanges(changes, state.edges) })),
  onConnect: (connection) =>
    set((state) => {
      const sourceHandle = connection.sourceHandle ?? HANDLE_OUT;
      const targetHandle = connection.targetHandle ?? HANDLE_IN;
      if (!connection.source || !connection.target) {
        return {};
      }
      if (connection.source === connection.target) {
        return {};
      }
      if (!sourceHandle.startsWith('out') || !targetHandle.startsWith('in')) {
        return {};
      }
      const exists = state.edges.some(
        (edge) =>
          edge.source === connection.source &&
          edge.target === connection.target &&
          (edge.sourceHandle ?? HANDLE_OUT) === sourceHandle &&
          (edge.targetHandle ?? HANDLE_IN) === targetHandle,
      );
      if (exists) {
        return {};
      }
      return {
        edges: addEdge(
          {
            ...connection,
            type: 'default',
            sourceHandle,
            targetHandle,
          },
          state.edges,
        ),
      };
    }),
  setActive: (active) => set({ active }),
  setSettings: (settings) => set({ settings }),
  setWorkflowId: (id) => set({ workflowId: id }),
  reset: () => set({ nodes: [], edges: [], active: false, settings: {}, workflowId: undefined }),
  saveWorkflow: async () => {
    const state = get();
    set({ isSaving: true, error: undefined });
    const workflow = toWorkflowPayload(state);
    return fetch(`${API_URL}/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: state.workflowId, name: 'Canvas workflow', workflow }),
    })
      .then((response) => readJson<WorkflowRecord>(response))
      .then((data) => {
        set({ workflowId: data.id, isSaving: false });
        rememberWorkflowId(data.id);
        return data.id;
      })
      .catch((err) => {
        set({ error: toMessage(err, 'Failed to save workflow'), isSaving: false });
        throw err;
      });
  },
  loadWorkflow: async (id: string) => {
    set({ isLoading: true, error: undefined });
    return fetch(`${API_URL}/workflows/${id}`)
      .then((response) => readJson<WorkflowRecord>(response, 'Workflow not found'))
      .then((data) => {
        const { nodes, edges } = toReactFlowState(data.workflow);
        set({
          workflowId: data.id,
          nodes,
          edges,
          active: data.workflow.active,
          settings: data.workflow.settings ?? {},
          isLoading: false,
        });
        rememberWorkflowId(data.id);
      })
      .catch((err) => {
        set({ error: toMessage(err, 'Failed to load workflow'), isLoading: false });
        throw err;
      });
  },
  loadLatest: async () => {
    set({ isLoading: true, error: undefined });
    return fetch(`${API_URL}/workflows`)
      .then((response) => readJson<WorkflowRecord[]>(response, 'Failed to list workflows'))
      .then((list) => {
        if (list.length === 0) {
          set({ isLoading: false });
          return;
        }
        return get()
          .loadWorkflow(list[0].id)
          .catch((err) => {
            set({ error: toMessage(err, 'Failed to load workflow'), isLoading: false });
            throw err;
          });
      })
      .catch((err) => {
        set({ error: toMessage(err, 'Failed to fetch workflows'), isLoading: false });
      });
  },
}));
