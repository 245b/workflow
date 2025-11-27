import { NodeOutput, NodeOutputItem } from './executionTypes.js';
import { WorkflowNode } from './workflowSchema.js';

export type NodeExecutionContext = {
  node: WorkflowNode;
  input: NodeOutput;
  parameters: Record<string, unknown>;
  executionInput: unknown;
  item?: NodeOutputItem;
  itemIndex?: number;
};

export interface NodeExecutor {
  supports: (node: WorkflowNode) => boolean;
  execute: (ctx: NodeExecutionContext) => Promise<NodeOutput>;
}

const toJsonRecord = (value: unknown): Record<string, unknown> => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return { value };
};

const buildScope = (itemIndex?: number) => (itemIndex === undefined ? undefined : { itemIndex });

const cleanStepText = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const normalized = trimmed.replace(/^[\s-]*\d+[.)-]?\s*/, '').replace(/^[\s-]*[-*]\s*/, '').trim();
  if (normalized) return normalized;
  return trimmed;
};

const readPathValue = (source: Record<string, unknown>, path: string) =>
  path
    .split('.')
    .filter(Boolean)
    .reduce<unknown>((current, key) => {
      if (!isRecord(current)) return undefined;
      return current[key];
    }, source);

const httpMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
};

const isJsonSerializable = (value: unknown, stack: Set<unknown> = new Set()): boolean => {
  if (value === null) return true;
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean' || type === 'undefined') return true;
  if (type === 'bigint' || type === 'function' || type === 'symbol') return false;
  if (Array.isArray(value)) {
    if (stack.has(value)) return false;
    stack.add(value);
    const valid = value.every((entry) => isJsonSerializable(entry, stack));
    stack.delete(value);
    return valid;
  }
  if (isRecord(value)) {
    if (stack.has(value)) return false;
    stack.add(value);
    const valid = Object.values(value).every((entry) => isJsonSerializable(entry, stack));
    stack.delete(value);
    return valid;
  }
  return false;
};

type HttpRequestConfig = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  retries: number;
  retryDelayMs: number;
  retryOn: number[];
  splitResponseItems: boolean;
  expectJson: boolean;
  expectedStatuses?: number[];
};

const hasContentTypeHeader = (headers: Record<string, string>) => {
  return Object.keys(headers).some((key) => key.toLowerCase() === 'content-type');
};

const buildHttpConfig = (parameters: Record<string, unknown>): HttpRequestConfig => {
  const toStatusCode = (value: unknown) => {
    const numeric = typeof value === 'string' ? Number(value) : value;
    if (typeof numeric === 'number' && Number.isInteger(numeric) && numeric >= 100 && numeric <= 599) {
      return numeric;
    }
    return undefined;
  };

  const urlValue = parameters.url;
  const url = typeof urlValue === 'string' ? urlValue.trim() : '';
  if (!url) {
    throw new Error('HTTP node requires a url string parameter');
  }

  const methodValue = parameters.method;
  const method = typeof methodValue === 'string' && methodValue.trim() ? methodValue.trim().toUpperCase() : 'GET';
  if (!httpMethods.includes(method)) {
    throw new Error(`HTTP node method must be one of: ${httpMethods.join(', ')}`);
  }

  const headers: Record<string, string> = {};
  const headersValue = parameters.headers;
  if (headersValue !== undefined) {
    if (!isRecord(headersValue)) {
      throw new Error('HTTP node headers must be an object');
    }
    Object.entries(headersValue).forEach(([key, value]) => {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        headers[key] = String(value);
        return;
      }
      throw new Error(`HTTP node header "${key}" must be a string, number, or boolean`);
    });
  }

  const body = parameters.body;
  if (body !== undefined && !isJsonSerializable(body)) {
    throw new Error('HTTP node body must be JSON-serializable');
  }

  const timeoutValue = parameters.timeoutMs ?? parameters.timeout;
  const timeoutMs =
    timeoutValue === undefined
      ? 10000
      : (() => {
          if (typeof timeoutValue === 'number' && Number.isFinite(timeoutValue) && timeoutValue > 0) return timeoutValue;
          throw new Error('HTTP node timeout must be a positive number');
        })();

  const retriesValue = parameters.retries;
  const retries =
    retriesValue === undefined
      ? 2
      : (() => {
          if (
            typeof retriesValue === 'number' &&
            Number.isInteger(retriesValue) &&
            retriesValue >= 0 &&
            retriesValue <= 5
          ) {
            return retriesValue;
          }
          throw new Error('HTTP node retries must be an integer between 0 and 5');
        })();

  const backoffValue = parameters.retryDelayMs ?? parameters.backoffMs;
  const retryDelayMs =
    backoffValue === undefined
      ? 500
      : (() => {
          if (typeof backoffValue === 'number' && Number.isFinite(backoffValue) && backoffValue >= 0) return backoffValue;
          throw new Error('HTTP node retry delay must be a non-negative number');
        })();

  const retryOnValue = parameters.retryOn;
  const retryOn =
    Array.isArray(retryOnValue) && retryOnValue.length
      ? retryOnValue.map((entry) => Number(entry)).filter((entry) => Number.isInteger(entry))
      : [408, 425, 429, 500, 502, 503, 504];

  const splitResponseItems =
    parameters.splitResponseItems === undefined ? true : Boolean(parameters.splitResponseItems);

  const expectJsonValue = parameters.expectJson;
  const expectJson = expectJsonValue === undefined ? true : Boolean(expectJsonValue);

  const expectedStatusValue = parameters.expectStatus;
  const expectedStatuses =
    expectedStatusValue === undefined
      ? undefined
      : (() => {
          const raw = Array.isArray(expectedStatusValue) ? expectedStatusValue : [expectedStatusValue];
          const codes = raw
            .map((entry) => toStatusCode(entry))
            .filter((code): code is number => code !== undefined);
          if (codes.length) return Array.from(new Set(codes));
          throw new Error('HTTP node expectStatus must be 3-digit status codes');
        })();

  return {
    url,
    method,
    headers,
    body,
    timeoutMs,
    retries,
    retryDelayMs,
    retryOn,
    splitResponseItems,
    expectJson,
    expectedStatuses,
  };
};

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const shouldRetryStatus = (status: number, retryOn: number[]) => {
  if (status === 408 || status === 425 || status === 429) return true;
  if (status >= 500 && status < 600) return true;
  return retryOn.includes(status);
};

const wrapFetchError = (err: unknown, config: HttpRequestConfig) => {
  if (err instanceof Error && err.name === 'AbortError') {
    return new Error(`HTTP request to ${config.url} timed out after ${config.timeoutMs}ms`);
  }
  if (err instanceof Error) return err;
  return new Error('HTTP request failed');
};

const requestWithRetry = (config: HttpRequestConfig): Promise<Response> => {
  const hasBody = config.method !== 'GET' && config.method !== 'HEAD';
  const payload =
    hasBody && config.body !== undefined ? (typeof config.body === 'string' ? config.body : JSON.stringify(config.body)) : undefined;
  const headers = { ...config.headers };
  if (hasBody && payload !== undefined && !hasContentTypeHeader(headers) && typeof config.body !== 'string') {
    headers['content-type'] = 'application/json';
  }

  const send = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      return await fetch(config.url, {
        method: config.method,
        headers,
        body: hasBody ? payload : undefined,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const attempt = (count: number): Promise<Response> =>
    send().then(
      (response) => {
        const shouldRetry = shouldRetryStatus(response.status, config.retryOn);
        if (!shouldRetry || count >= config.retries) return response;
        const waitMs = config.retryDelayMs * Math.pow(2, count);
        return delay(waitMs).then(() => attempt(count + 1));
      },
      (error) => {
        if (count >= config.retries) throw wrapFetchError(error, config);
        const waitMs = config.retryDelayMs * Math.pow(2, count);
        return delay(waitMs).then(() => attempt(count + 1));
      },
    );

  return attempt(0);
};

const parseResponseBody = async (
  response: Response,
): Promise<{ body: unknown; rawText: string; contentType: string }> => {
  const rawText = await response.text();
  const contentType = response.headers.get('content-type') ?? '';
  const expectsJson = contentType.toLowerCase().includes('json');
  if (!expectsJson) {
    try {
      return { body: JSON.parse(rawText), rawText, contentType };
    } catch {
      return { body: rawText, rawText, contentType };
    }
  }
  try {
    return { body: JSON.parse(rawText), rawText, contentType };
  } catch {
    return { body: rawText, rawText, contentType };
  }
};

type LlmRequestConfig = {
  url: string;
  method: string;
  model: string;
  prompt: string;
  system?: string;
  temperature: number;
  maxTokens?: number;
  topP?: number;
  headers: Record<string, string>;
  timeoutMs: number;
  retries: number;
  retryDelayMs: number;
  responsePath?: string;
  splitChoices: boolean;
  bodyOverride?: unknown;
  messagesOverride?: unknown[];
  usePrompt: boolean;
  minOutputChars: number;
  maxOutputChars: number;
};

const toHeaderRecord = (value: unknown): Record<string, string> => {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) {
    throw new Error('LLM node headers must be an object');
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, String(entry)]));
};

const resolveApiKey = (value: unknown) => {
  const direct = typeof value === 'string' && value.trim() ? value.trim() : undefined;
  if (direct) return direct;
  const envKeys = [
    process.env.LLM_API_KEY,
    process.env.OPENAI_API_KEY,
    process.env.AI_API_KEY,
    process.env.ANTHROPIC_API_KEY,
    process.env.DEEPSEEK_API_KEY,
  ];
  return envKeys.find((entry) => typeof entry === 'string' && entry.trim())?.trim();
};

const pickPathValue = (source: unknown, path?: string): unknown => {
  if (!path) return undefined;
  const parts = path.split('.');
  return parts.reduce<unknown>((acc, key) => {
    if (acc === undefined || acc === null) return undefined;
    if (Array.isArray(acc)) {
      const idx = Number(key);
      return Number.isInteger(idx) ? acc[idx] : undefined;
    }
    if (isRecord(acc)) {
      return acc[key];
    }
    return undefined;
  }, source);
};

const flattenContent = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const joined = value
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        if (isRecord(entry) && typeof entry.text === 'string') return entry.text;
        if (isRecord(entry) && typeof entry.content === 'string') return entry.content;
        return '';
      })
      .join('');
    return joined.trim() ? joined : undefined;
  }
  if (isRecord(value) && typeof value.text === 'string') return value.text;
  if (isRecord(value) && typeof value.content === 'string') return value.content;
  return undefined;
};

const choiceContent = (choice: unknown, responsePath?: string) => {
  const pathValue = pickPathValue(choice, responsePath);
  if (pathValue !== undefined) {
    const viaPath = flattenContent(pathValue);
    if (viaPath !== undefined) return viaPath;
  }
  if (isRecord(choice)) {
    const message = choice.message;
    if (isRecord(message)) {
      const content = flattenContent(message.content);
      if (content !== undefined) return content;
    }
    const fallback = flattenContent(choice.delta ?? choice.text ?? choice.content);
    if (fallback !== undefined) return fallback;
  }
  return undefined;
};

const enforceTextBounds = (text: string, config: LlmRequestConfig) => {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('LLM response contained no text content');
  }
  if (trimmed.length < config.minOutputChars) {
    throw new Error(`LLM response shorter than minOutputChars (${config.minOutputChars})`);
  }
  if (trimmed.length > config.maxOutputChars) {
    throw new Error(`LLM response exceeded maxOutputChars (${config.maxOutputChars})`);
  }
  return trimmed;
};

const buildLlmConfig = (parameters: Record<string, unknown>): LlmRequestConfig => {
  const urlValue = parameters.url;
  const url = typeof urlValue === 'string' && urlValue.trim() ? urlValue.trim() : 'https://api.openai.com/v1/chat/completions';
  if (!url) {
    throw new Error('LLM node requires a url');
  }
  const modelValue = parameters.model;
  const model = typeof modelValue === 'string' && modelValue.trim() ? modelValue.trim() : 'gpt-4o-mini';
  if (!model) {
    throw new Error('LLM node requires a model name');
  }
  const promptValue = parameters.prompt;
  if (typeof promptValue !== 'string' || !promptValue.trim()) {
    throw new Error('LLM node requires a prompt');
  }
  const systemValue = parameters.system;
  const system = typeof systemValue === 'string' ? systemValue : undefined;
  const temperatureValue = parameters.temperature;
  const temperature =
    typeof temperatureValue === 'number' && Number.isFinite(temperatureValue) ? temperatureValue : 0.7;
  const maxTokensValue = parameters.maxTokens ?? parameters.max_tokens;
  const maxTokens =
    typeof maxTokensValue === 'number' && Number.isInteger(maxTokensValue) && maxTokensValue > 0 ? maxTokensValue : undefined;
  const topPValue = parameters.topP ?? parameters.top_p;
  const topP =
    typeof topPValue === 'number' && Number.isFinite(topPValue) && topPValue > 0 && topPValue <= 1 ? topPValue : undefined;
  const headers = toHeaderRecord(parameters.headers);
  const apiKey = resolveApiKey(parameters.apiKey);
  const headerKeys = Object.keys(headers).map((key) => key.toLowerCase());
  const hasAuth = headerKeys.some((key) => key === 'authorization' || key === 'x-api-key');
  const authHeaders: Record<string, string> = apiKey && !hasAuth ? { authorization: `Bearer ${apiKey}` } : {};
  const timeoutValue = parameters.timeoutMs;
  const timeoutMs =
    typeof timeoutValue === 'number' && Number.isFinite(timeoutValue) && timeoutValue > 0 ? timeoutValue : 20000;
  const retriesValue = parameters.retries;
  const retries =
    typeof retriesValue === 'number' && Number.isInteger(retriesValue) && retriesValue >= 0 && retriesValue <= 5
      ? retriesValue
      : 3;
  const retryDelayValue = parameters.retryDelayMs;
  const retryDelayMs =
    typeof retryDelayValue === 'number' && Number.isFinite(retryDelayValue) && retryDelayValue >= 0 ? retryDelayValue : 800;
  const responsePathValue = parameters.responsePath;
  const responsePath =
    typeof responsePathValue === 'string' && responsePathValue.trim() ? responsePathValue.trim() : undefined;
  const splitChoicesValue = parameters.splitChoices;
  const splitChoices = splitChoicesValue === undefined ? true : Boolean(splitChoicesValue);
  const methodValue = parameters.method;
  const method = typeof methodValue === 'string' && methodValue.trim() ? methodValue.trim().toUpperCase() : 'POST';
  const bodyOverride = parameters.body;
  const messagesValue = parameters.messages;
  const messagesOverride = Array.isArray(messagesValue) ? messagesValue : undefined;
  const usePromptValue = parameters.usePrompt;
  const usePrompt = usePromptValue === undefined ? false : Boolean(usePromptValue);
  const needsAnthropicHeader =
    url.toLowerCase().includes('anthropic') &&
    !Object.keys(headers).some((key) => key.toLowerCase() === 'anthropic-version');
  const serviceHeaders: Record<string, string> = needsAnthropicHeader ? { 'anthropic-version': '2023-06-01' } : {};
  const minOutputValue = parameters.minOutputChars;
  const minOutputChars =
    typeof minOutputValue === 'number' && Number.isInteger(minOutputValue) && minOutputValue >= 0 && minOutputValue <= 50_000
      ? minOutputValue
      : 1;
  const maxOutputValue = parameters.maxOutputChars;
  const maxOutputChars =
    typeof maxOutputValue === 'number' &&
    Number.isInteger(maxOutputValue) &&
    maxOutputValue >= 10 &&
    maxOutputValue <= 200_000 &&
    maxOutputValue >= minOutputChars
      ? maxOutputValue
      : 40_000;
  return {
    url,
    method,
    model,
    prompt: promptValue,
    system,
    temperature,
    maxTokens,
    topP,
    headers: { ...headers, ...authHeaders, ...serviceHeaders },
    timeoutMs,
    retries,
    retryDelayMs,
    responsePath,
    splitChoices,
    bodyOverride,
    messagesOverride,
    usePrompt,
    minOutputChars,
    maxOutputChars,
  };
};

export class ManualTriggerExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'trigger';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    const payload = ctx.item?.json ?? ctx.executionInput ?? {};
    const json = toJsonRecord(payload);
    return { items: [{ json, scope: buildScope(ctx.itemIndex) }] };
  }
}

export class WebhookTriggerExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'webhook';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    const payload = ctx.item?.json ?? ctx.executionInput ?? {};
    return { items: [{ json: toJsonRecord(payload), scope: buildScope(ctx.itemIndex) }] };
  }
}

export class ScheduleTriggerExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'schedule';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    const payload =
      ctx.item?.json ?? ctx.executionInput ?? { scheduledAt: new Date().toISOString(), nodeId: ctx.node.id };
    return { items: [{ json: toJsonRecord(payload), scope: buildScope(ctx.itemIndex) }] };
  }
}

export class LoopTriggerExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'loop';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    const baseJson = toJsonRecord(ctx.executionInput ?? {});
    const loopInput = isRecord(baseJson.loop) ? (baseJson.loop as Record<string, unknown>) : {};
    const iterationValue = loopInput.iteration;
    const iteration =
      typeof iterationValue === 'number' && Number.isInteger(iterationValue) && iterationValue >= 1 ? iterationValue : 1;
    const startedAtValue = loopInput.startedAt;
    const startedAt =
      typeof startedAtValue === 'string' && startedAtValue.trim() ? startedAtValue : new Date().toISOString();
    const json = {
      ...baseJson,
      loop: {
        nodeId: ctx.node.id,
        iteration,
        startedAt,
        maxIterations: ctx.parameters?.maxIterations,
        mode: ctx.parameters?.mode,
        intervalMs: ctx.parameters?.intervalMs,
        initialDelayMs: ctx.parameters?.initialDelayMs,
        stopField: ctx.parameters?.stopField,
        stopValue: ctx.parameters?.stopValue,
        stopValues: ctx.parameters?.stopValues,
        stopExpression: ctx.parameters?.stopExpression,
        includeOutput: ctx.parameters?.includeOutput,
        continueOnError: ctx.parameters?.continueOnError,
        stopTimeoutSeconds: ctx.parameters?.stopTimeoutSeconds,
        previousOutput: loopInput.previousOutput,
        previousError: loopInput.previousError,
      },
    };
    return { items: [{ json, scope: buildScope(ctx.itemIndex) }] };
  }
}

export class ActionExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'action';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    const items = ctx.input.items.length ? ctx.input.items : [{ json: {} }];
    const mergedItems = items.map((item) => {
      const json = toJsonRecord(item.json);
      return { json: { ...json, ...(ctx.parameters ?? {}) }, scope: item.scope ?? buildScope(ctx.itemIndex) };
    });
    return { items: mergedItems };
  }
}

type ConditionBranch = { id: string; label: string; condition?: string };

const trimBranchLabel = (raw: string, index: number) => {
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

const parseLogicBranches = (logic: unknown): ConditionBranch[] => {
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
    const label = trimBranchLabel(condition || body || type, index);
    return { id: `out-branch-${index + 1}`, label, condition };
  });
};

const evalBranchCondition = (
  condition: string,
  ctx: NodeExecutionContext,
  base: Record<string, unknown>,
) => {
  const fn = new Function(
    'input',
    'item',
    'index',
    'params',
    'execution',
    `return Boolean(${condition});`,
  );
  return Boolean(fn(base, base, ctx.itemIndex ?? 0, ctx.parameters ?? {}, ctx.executionInput));
};

const selectLogicBranch = (
  branches: ConditionBranch[],
  ctx: NodeExecutionContext,
  base: Record<string, unknown>,
) => {
  for (const branch of branches) {
    const passed = branch.condition ? evalBranchCondition(branch.condition, ctx, base) : true;
    if (passed) return branch;
  }
  return undefined;
};

const predicateBranch = (predicate: unknown) => {
  const rawLabel =
    typeof predicate === 'string' ? predicate.trim() : predicate === undefined ? 'true' : String(predicate);
  const label = trimBranchLabel(rawLabel, 0);
  const passed = Boolean(predicate);
  const falseLabel = label.startsWith('not ') ? label : `not ${label}`;
  return { id: passed ? 'out-true' : 'out-false', label: passed ? label : falseLabel, passed };
};

const withBranchScope = (branchId: string | undefined, scope?: { itemIndex?: number }) => {
  if (!branchId) return scope;
  const base = scope ?? {};
  return { ...base, branch: branchId };
};

export class ConditionExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'condition';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    const base = toJsonRecord(ctx.item?.json ?? ctx.input.items[0]?.json ?? {});
    const branches = parseLogicBranches(ctx.parameters?.logic);
    const scopeBase = buildScope(ctx.itemIndex);
    const logicBranch = selectLogicBranch(branches, ctx, base);
    if (logicBranch) {
      const scope = withBranchScope(logicBranch.id, scopeBase);
      const json = { ...base, branch: logicBranch.id, branchLabel: logicBranch.label };
      return { items: [{ json, scope }] };
    }
    if (branches.length) return { items: [] };
    const predicate = ctx.parameters?.predicate;
    if (predicate !== undefined) {
      const branch = predicateBranch(predicate);
      const scope = withBranchScope(branch.id, scopeBase);
      const json = {
        ...base,
        passed: branch.passed,
        value: predicate,
        branch: branch.id,
        branchLabel: branch.label,
      };
      return { items: [{ json, scope }] };
    }
    return { items: [{ json: base, scope: scopeBase }] };
  }
}

export class HttpRequestExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'http';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    const config = buildHttpConfig(ctx.parameters ?? {});
    const response = await requestWithRetry(config);
    const parsed = await parseResponseBody(response);

    const declaredJson = parsed.contentType.toLowerCase().includes('json');
    const parsedIsJson = Array.isArray(parsed.body) || isRecord(parsed.body);
    const expectJsonFailed = config.expectJson && !parsedIsJson && !declaredJson;
    const statusMismatch = config.expectedStatuses ? !config.expectedStatuses.includes(response.status) : false;
    if (expectJsonFailed || statusMismatch) {
      const reasons: string[] = [];
      if (statusMismatch) {
        const expected = config.expectedStatuses ?? [];
        reasons.push(`status ${response.status} did not match expected ${expected.join(', ')}`);
      }
      if (expectJsonFailed) {
        const label = parsed.contentType || 'unknown content-type';
        const text = parsed.rawText.replace(/\s+/g, ' ').trim();
        const hint = text.toLowerCase().startsWith('<') ? ' (HTML detected)' : '';
        reasons.push(`response was ${label}${hint}, expected JSON`);
      }
      const preview = parsed.rawText.replace(/\s+/g, ' ').trim().slice(0, 240);
      const detail = preview ? `; body preview: ${preview}` : '';
      throw new Error(`HTTP response validation failed: ${reasons.join('; ')}${detail}`);
    }

    const meta = {
      status: response.status,
      ok: response.ok,
      headers: Object.fromEntries(response.headers.entries()),
      url: config.url,
      responseUrl: response.url,
      method: config.method,
      contentType: parsed.contentType,
    };

    if (Array.isArray(parsed.body) && config.splitResponseItems) {
      const items = parsed.body.map((entry) => ({
        json: { ...meta, body: entry },
        scope: buildScope(ctx.itemIndex),
      }));
      return { items };
    }

    return {
      items: [
        {
          json: { ...meta, body: parsed.body },
          scope: buildScope(ctx.itemIndex),
        },
      ],
    };
  }
}

export class LlmExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'llm';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    const config = buildLlmConfig(ctx.parameters ?? {});
    const defaultMessages = config.system
      ? [
          { role: 'system', content: config.system },
          { role: 'user', content: config.prompt },
        ]
      : [{ role: 'user', content: config.prompt }];
    const payload =
      config.bodyOverride !== undefined
        ? config.bodyOverride
        : (() => {
            const base: Record<string, unknown> = {
              model: config.model,
              temperature: config.temperature,
            };
            if (config.maxTokens !== undefined) base.max_tokens = config.maxTokens;
            if (config.topP !== undefined) base.top_p = config.topP;
            if (config.messagesOverride) {
              base.messages = config.messagesOverride;
              return base;
            }
            if (config.usePrompt) {
              base.prompt = config.prompt;
              return base;
            }
            base.messages = defaultMessages;
            return base;
          })();

    const headers = { ...config.headers };
    if (!hasContentTypeHeader(headers)) {
      headers['content-type'] = 'application/json';
    }
    const response = await requestWithRetry({
      url: config.url,
      method: config.method,
      headers,
      body: payload,
      timeoutMs: config.timeoutMs,
      retries: config.retries,
      retryDelayMs: config.retryDelayMs,
      retryOn: [408, 425, 429, 500, 502, 503, 504],
      splitResponseItems: false,
      expectJson: true,
      expectedStatuses: undefined,
    });
    const parsed = await parseResponseBody(response);
    const body = parsed.body;
    if (!response.ok) {
      const message =
        typeof body === 'string'
          ? body
          : (isRecord(body) && body.error ? JSON.stringify(body.error) : 'LLM request failed');
      throw new Error(message);
    }

    const parsedRecord: Record<string, unknown> = isRecord(body) ? body : { value: body };
    const rawChoices = parsedRecord.choices as unknown;
    const choices: unknown[] = Array.isArray(rawChoices) ? rawChoices : [];
    if (choices.length && config.splitChoices) {
      const items = choices.map((choice, idx) => {
        const text = choiceContent(choice, config.responsePath);
        const finish = isRecord(choice) && typeof choice.finish_reason === 'string' ? choice.finish_reason : undefined;
        const indexValue = isRecord(choice) && typeof choice.index === 'number' ? choice.index : idx;
        const content = text ?? choice;
        const textValue = typeof content === 'string' ? content : JSON.stringify(content);
        const bounded = enforceTextBounds(textValue, config);
        return {
          json: {
            text: bounded,
            model: (parsedRecord.model as string | undefined) ?? config.model,
            finishReason: finish,
            index: indexValue,
            usage: parsedRecord.usage ?? undefined,
            raw: parsed,
          },
          scope: buildScope(ctx.itemIndex),
        };
      });
      return { items };
    }

    const content = choiceContent(choices[0] ?? body, config.responsePath) ?? body;
    const textValue = typeof content === 'string' ? content : JSON.stringify(content);
    const bounded = enforceTextBounds(textValue, config);
    return {
      items: [
        {
          json: {
            text: bounded,
            model: (parsedRecord.model as string | undefined) ?? config.model,
            usage: parsedRecord.usage ?? undefined,
            raw: parsed,
          },
          scope: buildScope(ctx.itemIndex),
        },
      ],
    };
  }
}

export class PlanExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'plan';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    const base = toJsonRecord(ctx.item?.json ?? ctx.input.items[0]?.json ?? {});
    const params = ctx.parameters ?? {};
    const titleValue = params.title;
    const title = typeof titleValue === 'string' && titleValue.trim() ? titleValue.trim() : 'Plan';
    const maxValue = params.maxSteps;
    const maxSteps =
      typeof maxValue === 'number' && Number.isInteger(maxValue) && maxValue > 0 && maxValue <= 50 ? maxValue : 10;
    const delimiterValue = params.delimiter;
    const delimiter = typeof delimiterValue === 'string' && delimiterValue.length ? delimiterValue : '\n';
    const pathValue = params.sourcePath;
    const path = typeof pathValue === 'string' && pathValue.trim() ? pathValue.trim() : 'text';
    const pathText = (() => {
      const value = readPathValue(base, path);
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (Array.isArray(value)) {
        const joined = value.map((entry) => (typeof entry === 'string' ? entry : '')).filter(Boolean).join(delimiter);
        if (joined.trim()) return joined.trim();
      }
      return undefined;
    })();
    const planValue = params.plan;
    const planText = typeof planValue === 'string' && planValue.trim() ? planValue.trim() : undefined;
    const explicitSteps = Array.isArray(params.steps)
      ? params.steps.map((entry) => (typeof entry === 'string' ? entry : '')).filter(Boolean)
      : undefined;
    const rawText = planText ?? pathText;
    const rawSteps = explicitSteps ?? (rawText ? rawText.split(delimiter) : []);
    const steps = rawSteps
      .map((entry) => cleanStepText(entry))
      .filter(Boolean)
      .slice(0, maxSteps)
      .map((text, idx) => ({ order: idx + 1, text }));
    return {
      items: [
        {
          json: {
            title,
            steps,
            source: rawText ?? null,
          },
          scope: buildScope(ctx.itemIndex),
        },
      ],
    };
  }
}

export class EndNodeExecutor implements NodeExecutor {
  supports(node: WorkflowNode): boolean {
    return node.type === 'end';
  }

  async execute(ctx: NodeExecutionContext): Promise<NodeOutput> {
    return ctx.input;
  }
}

export const defaultExecutors: NodeExecutor[] = [
  new ManualTriggerExecutor(),
  new WebhookTriggerExecutor(),
  new ScheduleTriggerExecutor(),
  new LoopTriggerExecutor(),
  new ActionExecutor(),
  new ConditionExecutor(),
  new HttpRequestExecutor(),
  new LlmExecutor(),
  new PlanExecutor(),
  new EndNodeExecutor(),
];
