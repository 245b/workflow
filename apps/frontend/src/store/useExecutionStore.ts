import { create } from 'zustand';
import { API_URL } from '../lib/api';
import {
  ExecutionDetails,
  ExecutionStatus,
  ExecutionSummary,
  NodeStateMap,
} from '../types/execution';

type ExecutionState = {
  current?: ExecutionDetails;
  history: ExecutionSummary[];
  error?: string;
  setCurrent: (execution?: ExecutionDetails) => void;
  startExecution: (workflowId: string, input?: unknown) => Promise<string>;
  fetchExecution: (executionId: string) => Promise<ExecutionDetails | undefined>;
  fetchHistory: (workflowId: string) => Promise<void>;
  reset: () => void;
};

const toMessage = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

const readJson = async <T>(response: Response) => {
  if (response.ok) return (await response.json()) as T;
  const text = await response.text();
  throw new Error(text);
};

const mapExecutionDetails = (payload: unknown): ExecutionDetails => {
  const data = payload as ExecutionDetails;
  return {
    id: data.id,
    workflowId: data.workflowId,
    status: data.status,
    nodeStates: (data.nodeStates ?? {}) as NodeStateMap,
    input: data.input,
    startedAt: data.startedAt,
    finishedAt: data.finishedAt,
    error: data.error,
    logs: data.logs ?? [],
    finalOutput: data.finalOutput ?? null,
  };
};

export const useExecutionStore = create<ExecutionState>((set) => ({
  current: undefined,
  history: [],
  error: undefined,
  setCurrent: (execution) => set({ current: execution }),
  reset: () => set({ current: undefined, history: [], error: undefined }),
  startExecution: async (workflowId, input) =>
    fetch(`${API_URL}/api/workflows/${workflowId}/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input }),
    })
      .then((response) => readJson<{ executionId: string; status: ExecutionStatus }>(response))
      .then((data) => {
        set({
          current: {
            id: data.executionId,
            workflowId,
            status: data.status,
            nodeStates: {},
            input,
            logs: [],
            finalOutput: null,
          },
          error: undefined,
        });
        return data.executionId;
      })
      .catch((err) => {
        set({ error: toMessage(err, 'Failed to start execution') });
        throw err;
      }),
  fetchExecution: async (executionId: string) =>
    fetch(`${API_URL}/api/executions/${executionId}`)
      .then((response) => readJson<ExecutionDetails>(response))
      .then((payload) => {
        const details = mapExecutionDetails(payload);
        set({ current: details, error: undefined });
        return details;
      })
      .catch((err) => {
        set({ error: toMessage(err, 'Failed to fetch execution') });
        return undefined;
      }),
  fetchHistory: async (workflowId: string) =>
    fetch(`${API_URL}/api/workflows/${workflowId}/executions`)
      .then((response) => readJson<ExecutionSummary[]>(response))
      .then((data) => set({ history: data, error: undefined }))
      .catch((err) => set({ error: toMessage(err, 'Failed to load execution history') })),
}));
