import cron from 'node-cron';
import { ZodError, z } from 'zod';
import { Workflow, WorkflowNode } from './workflowSchema.js';

const scheduleParamsSchema = z
  .object({ cron: z.string().min(1, 'Cron expression is required') })
  .passthrough()
  .superRefine((val, ctx) => {
    if (!cron.validate(val.cron)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid cron expression', path: ['cron'] });
    }
  });

const statusCodeSchema = z
  .union([z.number(), z.string()])
  .transform((value) => (typeof value === 'string' ? Number(value) : value))
  .pipe(z.number().int().min(100).max(599));

const httpParamsSchema = z
  .object({
    url: z.string().min(1, 'HTTP url is required'),
    method: z.string().default('GET'),
    headers: z.record(z.string()).default({}),
    body: z.unknown().optional(),
    timeoutMs: z.number().int().positive().max(120_000).default(10_000),
    retries: z.number().int().min(0).max(5).default(2),
    retryDelayMs: z.number().int().min(0).max(60_000).default(500),
    retryOn: z.array(z.number().int()).default([408, 425, 429, 500, 502, 503, 504]),
    splitResponseItems: z.boolean().default(true),
    expectJson: z.boolean().default(true),
    expectStatus: z.union([statusCodeSchema, z.array(statusCodeSchema)]).optional(),
  })
  .catchall(z.unknown());

const webhookParamsSchema = z
  .object({
    secret: z.string().min(8, 'Webhook secret is required'),
    signatureHeader: z.string().min(1).default('x-workflowing-signature'),
    timestampHeader: z.string().min(1).default('x-workflowing-timestamp'),
    toleranceSeconds: z.number().int().min(0).max(3_600).default(300),
    idempotencyHeader: z.string().min(1).default('x-workflowing-id'),
    idempotencyTtlSeconds: z.number().int().min(0).max(86_400).default(3_600),
    maxBodyBytes: z.number().int().min(1_024).max(1_048_576).default(262_144),
  })
  .catchall(z.unknown());

const conditionParamsSchema = z
  .object({
    logic: z.string().optional(),
    predicate: z.union([z.boolean(), z.string(), z.number()]).optional(),
  })
  .catchall(z.unknown());

const llmParamsSchema = z
  .object({
    url: z.string().min(1, 'LLM url is required').default('https://api.openai.com/v1/chat/completions'),
    model: z.string().min(1, 'Model is required').default('gpt-4o-mini'),
    apiKey: z.string().optional(),
    headers: z.record(z.string()).default({}),
    prompt: z.string().min(1, 'Prompt is required'),
    system: z.string().optional(),
    temperature: z.number().min(0).max(2).default(0.7),
    topP: z.number().min(0).max(1).optional(),
    maxTokens: z.number().int().positive().max(160000).optional(),
    responsePath: z.string().default('choices.0.message.content'),
    timeoutMs: z.number().int().positive().max(120_000).default(20_000),
    retries: z.number().int().min(0).max(5).default(3),
    retryDelayMs: z.number().int().min(0).max(60_000).default(800),
    splitChoices: z.boolean().default(true),
    method: z.string().default('POST'),
    body: z.unknown().optional(),
    messages: z.array(z.unknown()).optional(),
    usePrompt: z.boolean().default(false),
    minOutputChars: z.number().int().min(0).max(50_000).default(1),
    maxOutputChars: z.number().int().min(10).max(200_000).default(40_000),
  })
  .catchall(z.unknown());

const planParamsSchema = z
  .object({
    title: z.string().default('Plan'),
    plan: z.string().optional(),
    steps: z.array(z.string()).optional(),
    sourcePath: z.string().default('text'),
    delimiter: z.string().default('\n'),
    maxSteps: z.number().int().min(1).max(50).default(10),
  })
  .catchall(z.unknown());

const loopParamsSchema = z
  .object({
    mode: z.enum(['count', 'until', 'interval']).default('count'),
    maxIterations: z.number().int().min(1).max(1000).default(3),
    intervalMs: z.number().int().min(0).max(86_400_000).default(0),
    initialDelayMs: z.number().int().min(0).max(86_400_000).default(0),
    stopField: z.string().optional(),
    stopValue: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
    stopValues: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
    stopExpression: z.string().optional(),
    includeOutput: z.boolean().default(true),
    continueOnError: z.boolean().default(false),
    stopTimeoutSeconds: z.number().int().min(1).max(86_400).optional(),
  })
  .catchall(z.unknown());

const passthroughParamsSchema = z.record(z.unknown()).default({});

const parameterSchemas: Record<WorkflowNode['type'], z.ZodTypeAny> = {
  trigger: passthroughParamsSchema,
  webhook: webhookParamsSchema,
  schedule: scheduleParamsSchema,
  loop: loopParamsSchema,
  action: passthroughParamsSchema,
  condition: conditionParamsSchema,
  http: httpParamsSchema,
  plan: planParamsSchema,
  llm: llmParamsSchema,
  end: passthroughParamsSchema,
};

const formatIssues = (error: ZodError, node: WorkflowNode) =>
  error.issues.map((issue) => ({
    ...issue,
    path: ['nodes', node.id, ...(issue.path ?? [])],
    message: `Node ${node.name}: ${issue.message}`,
  }));

export const normalizeNodeParameters = (node: WorkflowNode) => {
  const parser = parameterSchemas[node.type];
  if (!parser) {
    return node.parameters ?? {};
  }
  const result = parser.safeParse(node.parameters ?? {});
  if (result.success) {
    return result.data as Record<string, unknown>;
  }
  throw new ZodError(formatIssues(result.error, node));
};

export const normalizeWorkflow = (workflow: Workflow): Workflow => ({
  ...workflow,
  nodes: workflow.nodes.map((node) => ({
    ...node,
    parameters: normalizeNodeParameters(node),
  })),
});
