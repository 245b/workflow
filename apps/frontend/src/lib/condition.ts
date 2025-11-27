import { HANDLE_OUT } from '../types/workflow';

export type ConditionHandle = { id: string; label: string };

const trimLabel = (raw: string, index: number) => {
  const text = raw
    .replace(/\/\*/g, ' ')
    .replace(/\*\//g, ' ')
    .replace(/\/\/.*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text) {
    const limit = 32;
    return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
  }
  return `Branch ${index + 1}`;
};

const parseLogicHandles = (logic: unknown): ConditionHandle[] => {
  if (typeof logic !== 'string') return [];
  const text = logic.trim();
  if (!text) return [];
  const regex = /((?:else\s+)?if|else)\s*(?:\(([^)]*)\))?\s*{([^}]*)}/gis;
  const matches = [...text.matchAll(regex)];
  if (!matches.length) return [];
  return matches.map((match, index) => {
    const type = (match[1] ?? '').toLowerCase();
    const condition = type === 'else' ? undefined : (match[2]?.trim() ?? '');
    const body = match[3]?.trim() ?? '';
    const label = trimLabel(condition || body || type, index);
    return { id: `out-branch-${index + 1}`, label };
  });
};

const predicateHandles = (predicate: unknown): ConditionHandle[] => {
  if (predicate === undefined) return [];
  const raw =
    typeof predicate === 'string' ? predicate.trim() : predicate === null ? 'null' : String(predicate);
  const label = trimLabel(raw || 'true', 0);
  const falseLabel = label.startsWith('not ') ? label : `not ${label}`;
  return [
    { id: 'out-true', label },
    { id: 'out-false', label: falseLabel },
  ];
};

export const buildConditionHandles = (parameters?: Record<string, unknown>) => {
  const logicHandles = parseLogicHandles(parameters?.['logic']);
  if (logicHandles.length) return logicHandles;
  const predicate = parameters?.['predicate'];
  const predicateBranches = predicateHandles(predicate);
  if (predicateBranches.length) return predicateBranches;
  return [{ id: HANDLE_OUT, label: 'Next' }];
};
