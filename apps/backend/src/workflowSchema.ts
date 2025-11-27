import { z } from 'zod';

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

const validateHttpParameters = (
  parameters: Record<string, unknown>,
  ctx: z.RefinementCtx,
  path: Array<string | number>,
) => {
  const urlValue = parameters.url;
  const url = typeof urlValue === 'string' ? urlValue.trim() : '';
  if (!url) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'HTTP nodes require a non-empty string url',
      path: [...path, 'url'],
    });
  }
  if (url && !/^https?:\/\//i.test(url)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'HTTP node url must start with http:// or https://',
      path: [...path, 'url'],
    });
  }

  const methodValue = parameters.method;
  if (methodValue !== undefined) {
    const method = typeof methodValue === 'string' ? methodValue.trim().toUpperCase() : '';
    if (!method) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'HTTP node method must be a string',
        path: [...path, 'method'],
      });
    }
    if (method && !httpMethods.includes(method)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `HTTP node method must be one of: ${httpMethods.join(', ')}`,
        path: [...path, 'method'],
      });
    }
  }

  const headersValue = parameters.headers;
  if (headersValue !== undefined) {
    if (!isRecord(headersValue)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'HTTP node headers must be an object of string values',
        path: [...path, 'headers'],
      });
    }
    if (isRecord(headersValue)) {
      Object.entries(headersValue).forEach(([key, value]) => {
        if (typeof value !== 'string') {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'HTTP header values must be strings',
            path: [...path, 'headers', key],
          });
        }
      });
    }
  }

  const body = parameters.body;
  if (body !== undefined && !isJsonSerializable(body)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'HTTP node body must be JSON-serializable',
      path: [...path, 'body'],
    });
  }

  const timeoutValue = parameters.timeoutMs ?? parameters.timeout;
  if (timeoutValue !== undefined) {
    const isValidNumber = typeof timeoutValue === 'number' && Number.isFinite(timeoutValue) && timeoutValue > 0;
    if (!isValidNumber) {
      const timeoutKey = parameters.timeoutMs !== undefined ? 'timeoutMs' : 'timeout';
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'HTTP node timeout must be a positive number',
        path: [...path, timeoutKey],
      });
    }
  }

  const retriesValue = parameters.retries;
  if (retriesValue !== undefined) {
    const isValidRetries =
      typeof retriesValue === 'number' && Number.isInteger(retriesValue) && retriesValue >= 0 && retriesValue <= 5;
    if (!isValidRetries) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'HTTP node retries must be an integer between 0 and 5',
        path: [...path, 'retries'],
      });
    }
  }

  const backoffValue = parameters.backoffMs;
  if (backoffValue !== undefined) {
    const isValidBackoff = typeof backoffValue === 'number' && Number.isFinite(backoffValue) && backoffValue >= 0;
    if (!isValidBackoff) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'HTTP node backoffMs must be a non-negative number',
        path: [...path, 'backoffMs'],
      });
    }
  }

  const expectJsonValue = parameters.expectJson;
  if (expectJsonValue !== undefined && typeof expectJsonValue !== 'boolean') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'HTTP node expectJson must be a boolean',
      path: [...path, 'expectJson'],
    });
  }

  const expectStatusValue = parameters.expectStatus;
  if (expectStatusValue !== undefined) {
    const entries = Array.isArray(expectStatusValue) ? expectStatusValue : [expectStatusValue];
    const invalid = entries.some((entry) => {
      const numeric = typeof entry === 'string' ? Number(entry) : entry;
      return !(typeof numeric === 'number' && Number.isInteger(numeric) && numeric >= 100 && numeric <= 599);
    });
    if (invalid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'HTTP node expectStatus must be 3-digit HTTP codes',
        path: [...path, 'expectStatus'],
      });
    }
  }
};

const validateWebhookParameters = (
  parameters: Record<string, unknown>,
  ctx: z.RefinementCtx,
  path: Array<string | number>,
) => {
  const secretValue = parameters.secret;
  const secret = typeof secretValue === 'string' ? secretValue.trim() : '';
  if (!secret) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Webhook secret is required',
      path: [...path, 'secret'],
    });
  }
  if (secret && secret.length < 8) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Webhook secret must be at least 8 characters',
      path: [...path, 'secret'],
    });
  }

  const headerNameValue = parameters.idempotencyHeader;
  if (headerNameValue !== undefined && (typeof headerNameValue !== 'string' || !headerNameValue.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Webhook idempotencyHeader must be a non-empty string when provided',
      path: [...path, 'idempotencyHeader'],
    });
  }

  const ttlValue = parameters.idempotencyTtlSeconds;
  if (ttlValue !== undefined) {
    const isValidTtl = typeof ttlValue === 'number' && Number.isInteger(ttlValue) && ttlValue >= 0 && ttlValue <= 86_400;
    if (!isValidTtl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Webhook idempotencyTtlSeconds must be an integer between 0 and 86400',
        path: [...path, 'idempotencyTtlSeconds'],
      });
    }
  }

  const maxBytesValue = parameters.maxBodyBytes;
  if (maxBytesValue !== undefined) {
    const isValidMax =
      typeof maxBytesValue === 'number' &&
      Number.isInteger(maxBytesValue) &&
      maxBytesValue >= 1_024 &&
      maxBytesValue <= 1_048_576;
    if (!isValidMax) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Webhook maxBodyBytes must be between 1024 and 1048576',
        path: [...path, 'maxBodyBytes'],
      });
    }
  }
};

const validateLlmParameters = (
  parameters: Record<string, unknown>,
  ctx: z.RefinementCtx,
  path: Array<string | number>,
) => {
  const urlValue = parameters.url;
  const url = typeof urlValue === 'string' ? urlValue.trim() : '';
  if (!url) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM nodes require a non-empty string url',
      path: [...path, 'url'],
    });
  }
  if (url && !/^https?:\/\//i.test(url)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM node url must start with http:// or https://',
      path: [...path, 'url'],
    });
  }

  const modelValue = parameters.model;
  const model = typeof modelValue === 'string' ? modelValue.trim() : '';
  if (!model) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM node model is required',
      path: [...path, 'model'],
    });
  }

  const promptValue = parameters.prompt;
  const prompt = typeof promptValue === 'string' ? promptValue.trim() : '';
  if (!prompt) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM node prompt is required',
      path: [...path, 'prompt'],
    });
  }

  const apiKeyValue = parameters.apiKey;
  if (apiKeyValue !== undefined && typeof apiKeyValue !== 'string') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM node apiKey must be a string',
      path: [...path, 'apiKey'],
    });
  }

  const headersValue = parameters.headers;
  if (headersValue !== undefined) {
    if (!isRecord(headersValue)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node headers must be an object of string values',
        path: [...path, 'headers'],
      });
    }
    if (isRecord(headersValue)) {
      Object.entries(headersValue).forEach(([key, value]) => {
        if (typeof value !== 'string') {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'LLM header values must be strings',
            path: [...path, 'headers', key],
          });
        }
      });
    }
  }

  const temperatureValue = parameters.temperature;
  if (temperatureValue !== undefined) {
    const isValidTemp =
      typeof temperatureValue === 'number' && Number.isFinite(temperatureValue) && temperatureValue >= 0 && temperatureValue <= 2;
    if (!isValidTemp) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node temperature must be between 0 and 2',
        path: [...path, 'temperature'],
      });
    }
  }

  const maxTokensValue = parameters.maxTokens ?? parameters.max_tokens;
  if (maxTokensValue !== undefined) {
    const isValidMax =
      typeof maxTokensValue === 'number' && Number.isInteger(maxTokensValue) && maxTokensValue > 0 && maxTokensValue <= 160000;
    if (!isValidMax) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node maxTokens must be a positive integer up to 160000',
        path: [...path, 'maxTokens'],
      });
    }
  }

  const topPValue = parameters.topP ?? parameters.top_p;
  if (topPValue !== undefined) {
    const isValidTopP = typeof topPValue === 'number' && Number.isFinite(topPValue) && topPValue > 0 && topPValue <= 1;
    if (!isValidTopP) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node topP must be between 0 and 1',
        path: [...path, 'topP'],
      });
    }
  }

  const responsePathValue = parameters.responsePath;
  if (responsePathValue !== undefined && (typeof responsePathValue !== 'string' || !responsePathValue.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM node responsePath must be a non-empty string when provided',
      path: [...path, 'responsePath'],
    });
  }

  const methodValue = parameters.method;
  if (methodValue !== undefined && (typeof methodValue !== 'string' || !methodValue.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM node method must be a non-empty string when provided',
      path: [...path, 'method'],
    });
  }

  const bodyValue = parameters.body;
  if (bodyValue !== undefined && !isJsonSerializable(bodyValue)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM node body must be JSON-serializable',
      path: [...path, 'body'],
    });
  }

  const messagesValue = parameters.messages;
  if (messagesValue !== undefined && !Array.isArray(messagesValue)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM node messages must be an array',
      path: [...path, 'messages'],
    });
  }

  const usePromptValue = parameters.usePrompt;
  if (usePromptValue !== undefined && typeof usePromptValue !== 'boolean') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'LLM node usePrompt must be a boolean',
      path: [...path, 'usePrompt'],
    });
  }

  const timeoutValue = parameters.timeoutMs;
  if (timeoutValue !== undefined) {
    const isValidTimeout = typeof timeoutValue === 'number' && Number.isFinite(timeoutValue) && timeoutValue > 0;
    if (!isValidTimeout) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node timeoutMs must be a positive number',
        path: [...path, 'timeoutMs'],
      });
    }
  }

  const retriesValue = parameters.retries;
  if (retriesValue !== undefined) {
    const isValidRetries =
      typeof retriesValue === 'number' && Number.isInteger(retriesValue) && retriesValue >= 0 && retriesValue <= 5;
    if (!isValidRetries) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node retries must be an integer between 0 and 5',
        path: [...path, 'retries'],
      });
    }
  }

  const delayValue = parameters.retryDelayMs;
  if (delayValue !== undefined) {
    const isValidDelay = typeof delayValue === 'number' && Number.isFinite(delayValue) && delayValue >= 0;
    if (!isValidDelay) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node retryDelayMs must be a non-negative number',
        path: [...path, 'retryDelayMs'],
      });
    }
  }

  const minOutputValue = parameters.minOutputChars;
  if (minOutputValue !== undefined) {
    const isValidMin =
      typeof minOutputValue === 'number' && Number.isInteger(minOutputValue) && minOutputValue >= 0 && minOutputValue <= 50_000;
    if (!isValidMin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node minOutputChars must be between 0 and 50000',
        path: [...path, 'minOutputChars'],
      });
    }
  }

  const maxOutputValue = parameters.maxOutputChars;
  if (maxOutputValue !== undefined) {
    const isValidMax =
      typeof maxOutputValue === 'number' &&
      Number.isInteger(maxOutputValue) &&
      maxOutputValue >= 10 &&
      maxOutputValue <= 200_000;
    if (!isValidMax) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node maxOutputChars must be between 10 and 200000',
        path: [...path, 'maxOutputChars'],
      });
    }
    if (
      isValidMax &&
      minOutputValue !== undefined &&
      typeof minOutputValue === 'number' &&
      Number.isInteger(minOutputValue) &&
      minOutputValue > maxOutputValue
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'LLM node maxOutputChars must be greater than or equal to minOutputChars',
        path: [...path, 'maxOutputChars'],
      });
    }
  }
};

const validatePlanParameters = (
  parameters: Record<string, unknown>,
  ctx: z.RefinementCtx,
  path: Array<string | number>,
) => {
  const titleValue = parameters.title;
  if (titleValue !== undefined && (typeof titleValue !== 'string' || !titleValue.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Plan node title must be a non-empty string when provided',
      path: [...path, 'title'],
    });
  }

  const planValue = parameters.plan;
  if (planValue !== undefined && (typeof planValue !== 'string' || !planValue.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Plan node plan must be a non-empty string when provided',
      path: [...path, 'plan'],
    });
  }

  const stepsValue = parameters.steps;
  if (stepsValue !== undefined) {
    if (!Array.isArray(stepsValue)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Plan node steps must be an array of strings',
        path: [...path, 'steps'],
      });
    }
    if (Array.isArray(stepsValue)) {
      stepsValue.forEach((entry, idx) => {
        if (typeof entry !== 'string' || !entry.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Plan node steps must be non-empty strings',
            path: [...path, 'steps', idx],
          });
        }
      });
    }
  }

  const sourcePathValue = parameters.sourcePath;
  if (sourcePathValue !== undefined && (typeof sourcePathValue !== 'string' || !sourcePathValue.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Plan node sourcePath must be a non-empty string when provided',
      path: [...path, 'sourcePath'],
    });
  }

  const delimiterValue = parameters.delimiter;
  if (delimiterValue !== undefined && (typeof delimiterValue !== 'string' || !delimiterValue.length)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Plan node delimiter must be a non-empty string when provided',
      path: [...path, 'delimiter'],
    });
  }

  const maxStepsValue = parameters.maxSteps;
  const isValidMax =
    maxStepsValue === undefined ||
    (typeof maxStepsValue === 'number' && Number.isInteger(maxStepsValue) && maxStepsValue >= 1 && maxStepsValue <= 50);
  if (!isValidMax) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Plan node maxSteps must be an integer between 1 and 50',
      path: [...path, 'maxSteps'],
    });
  }
};

const validateLoopParameters = (
  parameters: Record<string, unknown>,
  ctx: z.RefinementCtx,
  path: Array<string | number>,
) => {
  const modeValue = parameters.mode;
  const mode = typeof modeValue === 'string' ? modeValue.trim() : 'count';
  const validModes = ['count', 'until', 'interval'];
  if (modeValue !== undefined && (!mode || !validModes.includes(mode))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Loop mode must be one of: count, until, interval',
      path: [...path, 'mode'],
    });
  }

  const maxIterationsValue = parameters.maxIterations;
  if (maxIterationsValue !== undefined) {
    const isValidCount =
      typeof maxIterationsValue === 'number' &&
      Number.isInteger(maxIterationsValue) &&
      maxIterationsValue >= 1 &&
      maxIterationsValue <= 1000;
    if (!isValidCount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Loop maxIterations must be an integer between 1 and 1000',
        path: [...path, 'maxIterations'],
      });
    }
  }

  const intervalValue = parameters.intervalMs;
  if (intervalValue !== undefined) {
    const isValidInterval =
      typeof intervalValue === 'number' && Number.isFinite(intervalValue) && intervalValue >= 0 && intervalValue <= 86_400_000;
    if (!isValidInterval) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Loop intervalMs must be a number between 0 and 86400000',
        path: [...path, 'intervalMs'],
      });
    }
  }

  const initialDelayValue = parameters.initialDelayMs;
  if (initialDelayValue !== undefined) {
    const isValidDelay =
      typeof initialDelayValue === 'number' &&
      Number.isFinite(initialDelayValue) &&
      initialDelayValue >= 0 &&
      initialDelayValue <= 86_400_000;
    if (!isValidDelay) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Loop initialDelayMs must be a number between 0 and 86400000',
        path: [...path, 'initialDelayMs'],
      });
    }
  }

  const stopFieldValue = parameters.stopField;
  if (stopFieldValue !== undefined && (typeof stopFieldValue !== 'string' || !stopFieldValue.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Loop stopField must be a non-empty string when provided',
      path: [...path, 'stopField'],
    });
  }

  const stopValue = parameters.stopValue;
  if (
    stopValue !== undefined &&
    !(
      typeof stopValue === 'string' ||
      typeof stopValue === 'number' ||
      typeof stopValue === 'boolean' ||
      stopValue === null
    )
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Loop stopValue must be a string, number, boolean, or null when provided',
      path: [...path, 'stopValue'],
    });
  }

  const stopValuesValue = parameters.stopValues;
  if (stopValuesValue !== undefined) {
    if (!Array.isArray(stopValuesValue)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Loop stopValues must be an array',
        path: [...path, 'stopValues'],
      });
    }
    if (Array.isArray(stopValuesValue)) {
      stopValuesValue.forEach((entry, idx) => {
        const valid =
          typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean' || entry === null;
        if (!valid) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Loop stopValues must contain strings, numbers, booleans, or null',
            path: [...path, 'stopValues', idx],
          });
        }
      });
    }
  }

  const stopExpressionValue = parameters.stopExpression;
  if (stopExpressionValue !== undefined && (typeof stopExpressionValue !== 'string' || !stopExpressionValue.trim())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Loop stopExpression must be a non-empty string when provided',
      path: [...path, 'stopExpression'],
    });
  }

  const includeOutputValue = parameters.includeOutput;
  if (includeOutputValue !== undefined && typeof includeOutputValue !== 'boolean') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Loop includeOutput must be a boolean',
      path: [...path, 'includeOutput'],
    });
  }

  const continueOnErrorValue = parameters.continueOnError;
  if (continueOnErrorValue !== undefined && typeof continueOnErrorValue !== 'boolean') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Loop continueOnError must be a boolean',
      path: [...path, 'continueOnError'],
    });
  }

  const stopTimeoutValue = parameters.stopTimeoutSeconds;
  if (stopTimeoutValue !== undefined) {
    const isValidStopTimeout =
      typeof stopTimeoutValue === 'number' &&
      Number.isInteger(stopTimeoutValue) &&
      stopTimeoutValue >= 1 &&
      stopTimeoutValue <= 86_400;
    if (!isValidStopTimeout) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Loop stopTimeoutSeconds must be between 1 and 86400 seconds',
        path: [...path, 'stopTimeoutSeconds'],
      });
    }
  }
};

export const nodeSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['trigger', 'webhook', 'schedule', 'loop', 'action', 'condition', 'http', 'plan', 'llm', 'end']),
  name: z.string().min(1),
  parameters: z.record(z.unknown()).default({}),
  position: z.object({
    x: z.number(),
    y: z.number(),
  }),
});

export const connectionSchema = z.object({
  source: z.string().min(1),
  sourceHandle: z.string().min(1),
  target: z.string().min(1),
  targetHandle: z.string().min(1),
});

const detectCycle = (nodes: string[], edges: Array<{ source: string; target: string }>) => {
  const adjacency = new Map<string, string[]>();
  nodes.forEach((id) => adjacency.set(id, []));
  edges.forEach(({ source, target }) => {
    adjacency.get(source)?.push(target);
  });

  const visited = new Set<string>();
  const stack = new Set<string>();

  const dfs = (node: string): boolean => {
    if (stack.has(node)) return true;
    if (visited.has(node)) return false;
    visited.add(node);
    stack.add(node);
    for (const neighbor of adjacency.get(node) ?? []) {
      if (dfs(neighbor)) return true;
    }
    stack.delete(node);
    return false;
  };

  return nodes.some((n) => dfs(n));
};

export const workflowSchema = z
  .object({
    nodes: z.array(nodeSchema),
    connections: z.array(connectionSchema),
    active: z.boolean().default(false),
    settings: z.record(z.unknown()).default({}),
  })
  .superRefine((val, ctx) => {
    const nodeIds = new Set<string>();
    val.nodes.forEach((node, idx) => {
      if (nodeIds.has(node.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate node id: ${node.id}`,
          path: ['nodes', idx, 'id'],
        });
      }
      nodeIds.add(node.id);

      if (node.type === 'http') {
        validateHttpParameters(node.parameters ?? {}, ctx, ['nodes', idx, 'parameters']);
      }

      if (node.type === 'llm') {
        validateLlmParameters(node.parameters ?? {}, ctx, ['nodes', idx, 'parameters']);
      }

      if (node.type === 'webhook') {
        validateWebhookParameters(node.parameters ?? {}, ctx, ['nodes', idx, 'parameters']);
      }

      if (node.type === 'plan') {
        validatePlanParameters(node.parameters ?? {}, ctx, ['nodes', idx, 'parameters']);
      }

      if (node.type === 'loop') {
        validateLoopParameters(node.parameters ?? {}, ctx, ['nodes', idx, 'parameters']);
      }
    });

    val.connections.forEach((conn, idx) => {
      if (!nodeIds.has(conn.source)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Unknown source node ${conn.source}`,
          path: ['connections', idx, 'source'],
        });
      }
      if (!nodeIds.has(conn.target)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Unknown target node ${conn.target}`,
          path: ['connections', idx, 'target'],
        });
      }
      if (conn.source === conn.target) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Self-referencing connections are not allowed',
          path: ['connections', idx],
        });
      }
      if (!conn.sourceHandle.startsWith('out')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Connections must start from an output handle',
          path: ['connections', idx, 'sourceHandle'],
        });
      }
      if (!conn.targetHandle.startsWith('in')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Connections must terminate at an input handle',
          path: ['connections', idx, 'targetHandle'],
        });
      }
    });

    const edges = val.connections.map((c) => ({ source: c.source, target: c.target }));
    if (detectCycle([...nodeIds], edges)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Workflows must form a DAG (no cycles allowed)',
        path: ['connections'],
      });
    }
  });

export type Workflow = z.infer<typeof workflowSchema>;
export type WorkflowNode = z.infer<typeof nodeSchema>;
export type WorkflowConnection = z.infer<typeof connectionSchema>;
