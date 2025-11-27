import { NodeOutput } from './executionTypes.js';

export type ExpressionContext = {
  getNodeOutput: (nodeId: string) => NodeOutput | undefined;
  getExecutionInput?: () => unknown;
  getItem?: () => Record<string, unknown> | undefined;
  getItemIndex?: () => number | undefined;
};

const EXPRESSION_REGEX = /{{\s*([^}]+)\s*}}/g;

const getPath = (source: unknown, path: string[]): unknown => {
  return path.reduce<unknown>((acc, key) => {
    if (acc === undefined || acc === null) {
      return undefined;
    }
    if (Array.isArray(acc)) {
      const index = Number(key);
      return Number.isInteger(index) ? acc[index] : undefined;
    }
    if (typeof acc === 'object' && key in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, source);
};

const resolveReference = (raw: string, ctx: ExpressionContext): unknown => {
  const parts = raw.trim().split('.');
  if (parts.length < 2) return undefined;
  if (parts[0] === 'nodes') {
    if (parts.length < 3) return undefined;
    const [, nodeId, scopeKey, ...path] = parts;
    if (scopeKey !== 'output') return undefined;
    const output = ctx.getNodeOutput(nodeId);
    if (!output) return undefined;
    if (!path.length) return output;
    if (path[0] === 'items') {
      return getPath(output, path);
    }
    const json = output.items?.[0]?.json;
    return getPath(json, path);
  }

  if (parts[0] === 'input') {
    const input = ctx.getExecutionInput?.();
    return getPath(input, parts.slice(1));
  }

  if (parts[0] === 'item') {
    const item = ctx.getItem?.();
    return getPath(item, parts.slice(1));
  }

  if (parts[0] === 'itemIndex') {
    return ctx.getItemIndex?.();
  }

  return undefined;
};

export const resolveValueWithContext = (value: unknown, ctx: ExpressionContext): unknown => {
  if (typeof value === 'string') {
    const matches = [...value.matchAll(EXPRESSION_REGEX)];
    if (!matches.length) return value;

    const resolved = matches.reduce(
      (state, match) => {
        const nextValue = resolveReference(match[1], ctx);
        const replacement =
          nextValue === undefined ? undefined : typeof nextValue === 'string' ? nextValue : JSON.stringify(nextValue);
        const text = replacement === undefined ? state.text : state.text.replace(match[0], replacement);
        return { text, single: nextValue };
      },
      { text: value, single: undefined as unknown },
    );

    if (matches.length === 1 && matches[0][0].trim() === value.trim() && resolved.single !== undefined) {
      return resolved.single;
    }

    return resolved.text;
  }

  if (Array.isArray(value)) {
    return value.map((entry) => resolveValueWithContext(entry, ctx));
  }

  if (value && typeof value === 'object') {
    const next: Record<string, unknown> = {};
    Object.entries(value).forEach(([key, entry]) => {
      next[key] = resolveValueWithContext(entry, ctx);
    });
    return next;
  }

  return value;
};
