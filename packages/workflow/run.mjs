#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import os from 'os';
import { createHmac, randomUUID } from 'crypto';
import { workflowSchema } from '../../apps/backend/dist/workflowSchema.js';
import { normalizeWorkflow } from '../../apps/backend/dist/workflowValidation.js';

const backendEnvPath = path.resolve(process.cwd(), 'apps/backend/.env');
const configPath = path.join(os.homedir(), '.workflowingrc');

const readEnvFile = (filePath) => {
  if (!fs.existsSync(filePath)) return { exists: false, values: {} };
  const text = fs.readFileSync(filePath, 'utf8');
  const values = text
    .split(/\r?\n/)
    .filter((line) => Boolean(line.trim()) && !line.trim().startsWith('#'))
    .reduce((acc, line) => {
      const idx = line.indexOf('=');
      if (idx <= 0) return acc;
      const key = line.slice(0, idx).trim();
      const value = line.slice(idx + 1).trim();
      return { ...acc, [key]: value };
    }, {});
  return { exists: true, values };
};

const readConfig = () => {
  if (!fs.existsSync(configPath)) return {};
  const text = fs.readFileSync(configPath, 'utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch (err) {
    return {};
  }
};

const writeConfig = (data) => {
  const json = JSON.stringify(data, null, 2);
  fs.writeFileSync(configPath, `${json}\n`);
};

const resolveDefaultApi = () => {
  const envApi = process.env.WORKFLOWING_API;
  if (envApi) return envApi;
  const backendEnv = readEnvFile(backendEnvPath);
  const port = backendEnv.values.PORT ?? process.env.PORT;
  if (port) return `http://localhost:${port}`;
  return 'http://localhost:3001';
};

const defaultApi = resolveDefaultApi();
const nodeTypes = ['trigger', 'webhook', 'schedule', 'loop', 'action', 'condition', 'http', 'plan', 'llm', 'end'];

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const buildContext = (args) => ({
  api: resolveApi(args),
  token: resolveToken(args),
  workflowId: resolveWorkflowId(args),
});

const resolveApi = (args) => {
  if (args.api) return args.api;
  const cfg = readConfig();
  if (cfg.api) return cfg.api;
  return defaultApi;
};

const resolveToken = (args) => {
  if (args.token) return args.token;
  if (process.env.WORKFLOWING_TOKEN) return process.env.WORKFLOWING_TOKEN;
  const cfg = readConfig();
  if (cfg.token) return cfg.token;
  return null;
};

const resolveWorkflowId = (args) => {
  if (args.workflowId) return args.workflowId;
  const cfg = readConfig();
  if (cfg.workflowId) return cfg.workflowId;
  return null;
};

const readJsonFile = async (filePath) => {
  const abs = path.resolve(process.cwd(), filePath);
  const text = await fs.promises.readFile(abs, 'utf8');
  if (!text.trim()) {
    throw new Error(`File ${abs} is empty`);
  }
  return JSON.parse(text);
};

const readStdinJson = () =>
  new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) {
        resolve({});
        return;
      }
      resolve(JSON.parse(text));
    });
    process.stdin.on('error', (err) => reject(err));
  });

const readInput = async (value) => {
  if (!value) return undefined;
  if (value === '-') return readStdinJson();
  const abs = path.resolve(process.cwd(), value);
  if (fs.existsSync(abs)) return readJsonFile(abs);
  return JSON.parse(value);
};

const normalizeOrThrow = (workflow) => {
  const parsed = workflowSchema.safeParse(workflow);
  if (parsed.success) return normalizeWorkflow(parsed.data);
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join('.')} -> ${issue.message}`)
    .join('\n  ');
  throw new Error(`Invalid workflow payload:\n  ${details}`);
};

const loadWorkflowSource = async (args) => {
  if (args.file) {
    const abs = path.resolve(process.cwd(), args.file);
    const raw = await readJsonFile(abs);
    const hasWrapper = raw && typeof raw === 'object' && !Array.isArray(raw) && raw.workflow;
    const payload = hasWrapper ? raw.workflow : raw;
    const workflow = normalizeOrThrow(payload);
    const id = raw.id ?? args.workflowId ?? null;
    const name = raw.name ?? null;
    return { source: 'file', path: abs, workflow, id, name, wrapper: hasWrapper, raw };
  }
  const ctx = buildContext(args);
  if (!ctx.workflowId) throw new Error('Provide --workflow or --file');
  await ensureBackendReady(ctx.api, ctx.token);
  const record = await fetchJson(`${ctx.api}/workflows/${ctx.workflowId}`, undefined, ctx.token);
  const workflow = normalizeOrThrow(record.workflow);
  return { source: 'remote', api: ctx.api, token: ctx.token, id: record.id, name: record.name, workflow };
};

const persistWorkflowSource = async (info, nextWorkflow, nameOverride) => {
  if (info.source === 'file') {
    const payload = info.wrapper ? { ...info.raw, workflow: nextWorkflow } : nextWorkflow;
    const text = `${JSON.stringify(payload, null, 2)}\n`;
    await fs.promises.writeFile(info.path, text);
    console.log(`Wrote workflow to ${info.path}`);
    return { id: info.id ?? null, name: nameOverride ?? info.name ?? null, workflow: nextWorkflow };
  }
  const name = nameOverride ?? info.name ?? 'Headless workflow';
  const saved = await putWorkflow(info.api, info.id, { name, workflow: nextWorkflow }, info.token);
  console.log(`Saved workflow ${saved.id} (${saved.name})`);
  return saved;
};

const parseArgs = (tokens, state = {}) => {
  if (!tokens.length) return state;
  const [head, ...tail] = tokens;
  if (!state.command && !head.startsWith('-')) {
    const next = tail[0];
    if (!state.subcommand && next && !next.startsWith('-')) {
      return parseArgs(tail.slice(1), { ...state, command: head, subcommand: next });
    }
    return parseArgs(tail, { ...state, command: head });
  }
  if (head === '--file' || head === '-f') {
    const value = tail[0];
    if (!value) throw new Error('Missing --file path');
    return parseArgs(tail.slice(1), { ...state, file: value });
  }
  if (head === '--workflow' || head === '-w' || head === '--id') {
    const value = tail[0];
    if (!value) throw new Error('Missing --workflow value');
    return parseArgs(tail.slice(1), { ...state, workflowId: value });
  }
  if (head === '--block') {
    const value = tail[0];
    if (!value) throw new Error('Missing --block value');
    return parseArgs(tail.slice(1), { ...state, blockId: value });
  }
  if (head === '--node-id') {
    const value = tail[0];
    if (!value) throw new Error('Missing --node-id value');
    return parseArgs(tail.slice(1), { ...state, nodeId: value });
  }
  if (head === '--execution' || head === '--exec' || head === '-e') {
    const value = tail[0];
    if (!value) throw new Error('Missing --execution value');
    return parseArgs(tail.slice(1), { ...state, executionId: value });
  }
  if (head === '--name' || head === '-n') {
    const value = tail[0];
    if (!value) throw new Error('Missing --name value');
    return parseArgs(tail.slice(1), { ...state, name: value });
  }
  if (head === '--type') {
    const value = tail[0];
    if (!value) throw new Error('Missing --type value');
    return parseArgs(tail.slice(1), { ...state, type: value });
  }
  if (head === '--api') {
    const value = tail[0];
    if (!value) throw new Error('Missing --api value');
    return parseArgs(tail.slice(1), { ...state, api: value });
  }
  if (head === '--token') {
    const value = tail[0];
    if (!value) throw new Error('Missing --token value');
    return parseArgs(tail.slice(1), { ...state, token: value });
  }
  if (head === '--input' || head === '-i') {
    const value = tail[0];
    if (!value) throw new Error('Missing --input value');
    return parseArgs(tail.slice(1), { ...state, input: value });
  }
  if (head === '--run') return parseArgs(tail, { ...state, run: true });
  if (head === '--no-poll') return parseArgs(tail, { ...state, poll: false });
  if (head === '--json') return parseArgs(tail, { ...state, json: true });
  if (head === '--active') return parseArgs(tail, { ...state, active: true });
  if (head === '--inactive') return parseArgs(tail, { ...state, inactive: true });
  if (head === '--out') {
    const value = tail[0];
    if (!value) throw new Error('Missing --out path');
    return parseArgs(tail.slice(1), { ...state, outFile: value });
  }
  if (head === '--limit') {
    const value = tail[0];
    if (!value) throw new Error('Missing --limit value');
    const num = Number(value);
    if (!Number.isFinite(num)) throw new Error('Invalid --limit value');
    return parseArgs(tail.slice(1), { ...state, limit: num });
  }
  if (head === '--count') {
    const value = tail[0];
    if (!value) throw new Error('Missing --count value');
    const num = Number(value);
    if (!Number.isInteger(num) || num <= 0) throw new Error('Invalid --count value');
    return parseArgs(tail.slice(1), { ...state, count: num });
  }
  if (head === '--concurrency') {
    const value = tail[0];
    if (!value) throw new Error('Missing --concurrency value');
    const num = Number(value);
    if (!Number.isInteger(num) || num <= 0) throw new Error('Invalid --concurrency value');
    return parseArgs(tail.slice(1), { ...state, concurrency: num });
  }
  if (head === '--delay') {
    const value = tail[0];
    if (!value) throw new Error('Missing --delay value');
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) throw new Error('Invalid --delay value');
    return parseArgs(tail.slice(1), { ...state, delay: num });
  }
  if (head === '--node') {
    const value = tail[0];
    if (!value) throw new Error('Missing --node value (format: type:name or id:type:name)');
    const nodes = state.nodes ?? [];
    return parseArgs(tail.slice(1), { ...state, nodes: [...nodes, value] });
  }
  if (head === '--connect' || head === '--edge') {
    const value = tail[0];
    if (!value) throw new Error('Missing --connect value (format: source->target or source:out->target:in)');
    const connections = state.connections ?? [];
    return parseArgs(tail.slice(1), { ...state, connections: [...connections, value] });
  }
  if (head === '--param') {
    const value = tail[0];
    if (!value) throw new Error('Missing --param value (format: node.key=value)');
    const params = state.params ?? [];
    return parseArgs(tail.slice(1), { ...state, params: [...params, value] });
  }
  if (head === '--key') {
    const value = tail[0];
    if (!value) throw new Error('Missing --key value');
    const keys = state.keys ?? [];
    return parseArgs(tail.slice(1), { ...state, keys: [...keys, value] });
  }
  if (head === '--from') {
    const value = tail[0];
    if (!value) throw new Error('Missing --from value');
    return parseArgs(tail.slice(1), { ...state, from: value });
  }
  if (head === '--to') {
    const value = tail[0];
    if (!value) throw new Error('Missing --to value');
    return parseArgs(tail.slice(1), { ...state, to: value });
  }
  if (head === '--source-handle') {
    const value = tail[0];
    if (!value) throw new Error('Missing --source-handle value');
    return parseArgs(tail.slice(1), { ...state, sourceHandle: value });
  }
  if (head === '--target-handle') {
    const value = tail[0];
    if (!value) throw new Error('Missing --target-handle value');
    return parseArgs(tail.slice(1), { ...state, targetHandle: value });
  }
  if (head === '--after') {
    const value = tail[0];
    if (!value) throw new Error('Missing --after value');
    return parseArgs(tail.slice(1), { ...state, after: value });
  }
  if (head === '--before') {
    const value = tail[0];
    if (!value) throw new Error('Missing --before value');
    return parseArgs(tail.slice(1), { ...state, before: value });
  }
  if (state.command === 'node' && state.subcommand === 'param' && !state.paramMode && !head.startsWith('-')) {
    return parseArgs(tail, { ...state, paramMode: head });
  }
  if (head === '--save') return parseArgs(tail, { ...state, save: true });
  if (head === '--help' || head === '-h') return { ...state, help: true };
  if (!head.startsWith('-') && state.command) {
    if (state.command === 'execution' && !state.executionId) return parseArgs(tail, { ...state, executionId: head });
    if (!state.workflowId) return parseArgs(tail, { ...state, workflowId: head });
  }
  return parseArgs(tail, state);
};

const fetchJson = async (url, init, token) => {
  const headers = { 'content-type': 'application/json', ...(init?.headers ?? {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const text = await response.text();
    const message = text.trim() ? text : `Request failed (${response.status})`;
    throw new Error(message);
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('json')) {
    const text = await response.text();
    if (!text.trim()) return {};
    return JSON.parse(text);
  }
  return response.json();
};

const fetchBlocks = (api, token) => fetchJson(`${api}/api/blocks`, undefined, token);

const fetchBlock = (api, id, token) => fetchJson(`${api}/api/blocks/${id}`, undefined, token);

const fetchHealth = async (api, token) => {
  const base = { status: 'down', database: false, queue: false };
  const health = await fetchJson(`${api}/health`, undefined, token).catch((err) => ({
    ...base,
    error: err instanceof Error ? err.message : String(err),
  }));
  const issues = [];
  if (!health.database) issues.push('database');
  if (!health.queue) issues.push('queue');
  if (health.error) issues.push(`unreachable: ${health.error}`);
  const ok = health.status === 'ok' && issues.length === 0;
  return { ...base, ...health, ok, issues };
};

const envReport = (api) => {
  const backendEnv = readEnvFile(backendEnvPath);
  const port = backendEnv.values.PORT ?? process.env.PORT ?? null;
  const databaseUrl = backendEnv.values.DATABASE_URL ?? process.env.DATABASE_URL ?? null;
  const redisUrl = backendEnv.values.REDIS_URL ?? process.env.REDIS_URL ?? null;
  const envApi = process.env.WORKFLOWING_API ?? null;
  return {
    apiBase: api,
    envApi,
    backendEnvPath,
    backendEnvFound: backendEnv.exists,
    backendEnvKeys: Object.keys(backendEnv.values),
    port,
    databaseUrl,
    redisUrl,
  };
};

const ensureBackendReady = async (api, token) => {
  const health = await fetchHealth(api, token);
  if (health.ok) return;
  const missing = health.issues.join(', ') || 'unknown issue';
  throw new Error(`Backend not ready at ${api} (missing: ${missing})`);
};

const postWorkflow = (api, payload, token) =>
  fetchJson(
    `${api}/workflows`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
  );

const putWorkflow = (api, id, payload, token) =>
  fetchJson(
    `${api}/workflows/${id}`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
    token,
  );

const saveWorkflowRecord = (api, id, payload, token) => {
  if (id) return putWorkflow(api, id, payload, token);
  return postWorkflow(api, payload, token);
};

const applyActiveFlag = (workflow, args) => {
  if (args.active) return { ...workflow, active: true };
  if (args.inactive) return { ...workflow, active: false };
  return workflow;
};

const remapBlockWorkflow = (payload) => {
  const idMap = new Map();
  const nodes = payload.workflow.nodes.map((node) => {
    const id = randomUUID();
    idMap.set(node.id, id);
    const position = node.position ?? { x: 0, y: 0 };
    return { ...node, id, position };
  });
  const connections = payload.workflow.connections.map((conn) => ({
    source: idMap.get(conn.source) ?? conn.source,
    sourceHandle: conn.sourceHandle,
    target: idMap.get(conn.target) ?? conn.target,
    targetHandle: conn.targetHandle,
  }));
  const workflow = { ...payload.workflow, nodes, connections };
  return { ...payload, workflow };
};

const mergeBlock = (baseWorkflow, blockWorkflow) => {
  const baseX = baseWorkflow.nodes.reduce((acc, node) => Math.max(acc, node.position?.x ?? 0), 0);
  const baseY = baseWorkflow.nodes.reduce((acc, node) => Math.max(acc, node.position?.y ?? 0), 0);
  const offsetX = baseWorkflow.nodes.length ? baseX + 200 : 0;
  const offsetY = baseWorkflow.nodes.length ? baseY + 120 : 0;
  const nodes = [
    ...baseWorkflow.nodes,
    ...blockWorkflow.nodes.map((node) => ({
      ...node,
      position: {
        x: (node.position?.x ?? 0) + offsetX,
        y: (node.position?.y ?? 0) + offsetY,
      },
    })),
  ];
  const connections = [...baseWorkflow.connections, ...blockWorkflow.connections];
  const active = baseWorkflow.nodes.length ? baseWorkflow.active : blockWorkflow.active;
  const settings = { ...(baseWorkflow.settings ?? {}), ...(blockWorkflow.settings ?? {}) };
  return normalizeOrThrow({ ...baseWorkflow, nodes, connections, active, settings });
};

const stateDiff = (nodeStates, seen) =>
  Object.entries(nodeStates ?? {}).flatMap(([id, state]) => {
    const prev = seen.get(id);
    seen.set(id, state);
    if (!prev) return [`${id} -> ${state.status ?? 'pending'}`];
    if (prev.status !== state.status) return [`${id} -> ${state.status ?? 'pending'}`];
    if (state.error && state.error !== prev.error) return [`${id} error: ${state.error}`];
    return [];
  });

const parseJsonish = (value) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null') return null;
  if (value === 'undefined') return undefined;
  const num = Number(value);
  if (Number.isFinite(num) && value.trim() !== '') return num;
  if (value.startsWith('{') || value.startsWith('[') || value.startsWith('"')) {
    try {
      return JSON.parse(value);
    } catch (err) {
      return value;
    }
  }
  return value;
};

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const toHeaders = (value) => {
  if (value === undefined || value === null) return {};
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return {};
    const parsed = JSON.parse(trimmed);
    if (!isRecord(parsed)) throw new Error('Headers JSON must be an object');
    return Object.fromEntries(Object.entries(parsed).map(([key, entry]) => [key, String(entry)]));
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, String(entry)]));
  }
  throw new Error('Headers must be an object or JSON string');
};

const parseNodeToken = (token, index) => {
  const parts = token.split(':');
  if (parts.length < 2) throw new Error('Node format: type:name or id:type:name');
  const hasId = parts.length >= 3;
  const id = hasId ? parts[0] : `node-${index + 1}`;
  const type = hasId ? parts[1] : parts[0];
  const rawName = hasId ? parts.slice(2).join(':') : parts[1];
  const name = rawName.trim() ? rawName : type;
  if (!nodeTypes.includes(type)) throw new Error(`Unknown node type "${type}" (available: ${nodeTypes.join(', ')})`);
  const x = 240 * index;
  const y = 120 * (index % 2);
  return { id, type, name, position: { x, y }, parameters: {} };
};

const parseParamToken = (token) => {
  const idx = token.indexOf('=');
  if (idx <= 0) throw new Error('Param format: node.key=value');
  const left = token.slice(0, idx).trim();
  const rawValue = token.slice(idx + 1).trim();
  const parts = left.split('.');
  if (parts.length < 2) throw new Error('Param format: node.key=value');
  const nodeId = parts[0];
  const key = parts.slice(1).join('.');
  if (!nodeId || !key) throw new Error('Param requires node id and key');
  const value = parseJsonish(rawValue);
  return { nodeId, key, value };
};

const parseKeyValue = (token) => {
  const idx = token.indexOf('=');
  if (idx <= 0) throw new Error('Param format: key=value');
  const key = token.slice(0, idx).trim();
  const rawValue = token.slice(idx + 1).trim();
  if (!key) throw new Error('Param requires key=value');
  const value = parseJsonish(rawValue);
  return { key, value };
};

const applyParams = (nodes, paramTokens = []) => {
  if (!paramTokens.length) return nodes;
  const setPath = (source, path, value) => {
    const parts = path.split('.');
    const [head, ...tail] = parts;
    if (!tail.length) return { ...source, [head]: value };
    const child = isRecord(source[head]) ? source[head] : {};
    const nextChild = setPath(child, tail.join('.'), value);
    return { ...source, [head]: nextChild };
  };
  const table = paramTokens.reduce((acc, token) => {
    const parsed = parseParamToken(token);
    const current = acc[parsed.nodeId] ?? {};
    const next = setPath(current, parsed.key, parsed.value);
    return { ...acc, [parsed.nodeId]: next };
  }, {});
  return nodes.map((node) => {
    const params = table[node.id];
    if (!params) return node;
    return { ...node, parameters: { ...(node.parameters ?? {}), ...params } };
  });
};

const parseConnectionToken = (token) => {
  const parts = token.split('->');
  if (parts.length !== 2) throw new Error('Connection format: source->target or source:out->target:in');
  const [left, right] = parts;
  const leftParts = left.split(':');
  const rightParts = right.split(':');
  const source = leftParts[0];
  const sourceHandle = leftParts[1] ?? 'out-1';
  const target = rightParts[0];
  const targetHandle = rightParts[1] ?? 'in-1';
  if (!source || !target) throw new Error('Connection requires source and target');
  return { source, sourceHandle, target, targetHandle };
};

const positionForNewNode = (nodes, afterId, beforeId) => {
  const defaultIndex = nodes.length;
  const fallback = { x: 240 * defaultIndex, y: 120 * (defaultIndex % 2) };
  if (afterId) {
    const anchor = nodes.find((node) => node.id === afterId);
    if (anchor) return { x: anchor.position?.x ? anchor.position.x + 240 : fallback.x, y: anchor.position?.y ?? fallback.y };
  }
  if (beforeId) {
    const anchor = nodes.find((node) => node.id === beforeId);
    if (anchor) return { x: anchor.position?.x ? anchor.position.x - 240 : fallback.x, y: anchor.position?.y ?? fallback.y };
  }
  return fallback;
};

const ensureNode = (nodes, nodeId) => {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error(`Node not found: ${nodeId}`);
  return node;
};

const addNode = (workflow, args) => {
  if (!args.type) throw new Error('Provide --type for node add');
  if (!nodeTypes.includes(args.type)) throw new Error(`Unknown node type "${args.type}" (available: ${nodeTypes.join(', ')})`);
  const id = args.nodeId ?? `node-${workflow.nodes.length + 1}`;
  const name = args.name ?? args.type;
  const position = positionForNewNode(workflow.nodes, args.after, args.before);
  const node = { id, type: args.type, name, parameters: {}, position };
  const next = { ...workflow, nodes: [...workflow.nodes, node] };
  return normalizeOrThrow(next);
};

const updateNode = (workflow, args) => {
  const nodeId = args.nodeId;
  if (!nodeId) throw new Error('Provide --node-id for node update');
  const target = ensureNode(workflow.nodes, nodeId);
  const type = args.type ?? target.type;
  if (!nodeTypes.includes(type)) throw new Error(`Unknown node type "${type}" (available: ${nodeTypes.join(', ')})`);
  const name = args.name ?? target.name;
  const nodes = workflow.nodes.map((node) => (node.id === nodeId ? { ...node, name, type } : node));
  return normalizeOrThrow({ ...workflow, nodes });
};

const removeNode = (workflow, args) => {
  const nodeId = args.nodeId;
  if (!nodeId) throw new Error('Provide --node-id for node remove');
  ensureNode(workflow.nodes, nodeId);
  const nodes = workflow.nodes.filter((node) => node.id !== nodeId);
  const connections = workflow.connections.filter(
    (conn) => conn.source !== nodeId && conn.target !== nodeId,
  );
  return normalizeOrThrow({ ...workflow, nodes, connections });
};

const connectNodes = (workflow, args) => {
  const source = args.from;
  const target = args.to;
  if (!source || !target) throw new Error('Provide --from and --to for connect');
  ensureNode(workflow.nodes, source);
  ensureNode(workflow.nodes, target);
  const sourceHandle = args.sourceHandle ?? 'out-1';
  const targetHandle = args.targetHandle ?? 'in-1';
  const exists = workflow.connections.some(
    (conn) =>
      conn.source === source &&
      conn.target === target &&
      (conn.sourceHandle ?? 'out-1') === sourceHandle &&
      (conn.targetHandle ?? 'in-1') === targetHandle,
  );
  if (exists) return workflow;
  const connection = { source, target, sourceHandle, targetHandle };
  return normalizeOrThrow({ ...workflow, connections: [...workflow.connections, connection] });
};

const disconnectNodes = (workflow, args) => {
  const source = args.from;
  const target = args.to;
  if (!source || !target) throw new Error('Provide --from and --to for disconnect');
  const sourceHandle = args.sourceHandle ?? null;
  const targetHandle = args.targetHandle ?? null;
  const connections = workflow.connections.filter((conn) => {
    if (conn.source !== source) return true;
    if (conn.target !== target) return true;
    if (sourceHandle && conn.sourceHandle !== sourceHandle) return true;
    if (targetHandle && conn.targetHandle !== targetHandle) return true;
    return false;
  });
  return normalizeOrThrow({ ...workflow, connections });
};

const setNodeParams = (workflow, args) => {
  const nodeId = args.nodeId;
  if (!nodeId) throw new Error('Provide --node-id for param set');
  const tokens = args.params ?? [];
  if (!tokens.length) throw new Error('Provide at least one --param key=value');
  const target = ensureNode(workflow.nodes, nodeId);
  const updates = tokens.map((token) => parseKeyValue(token));
  const merged = updates.reduce(
    (acc, item) => ({ ...acc, [item.key]: item.value }),
    target.parameters ?? {},
  );
  const nodes = workflow.nodes.map((node) => (node.id === nodeId ? { ...node, parameters: merged } : node));
  return normalizeOrThrow({ ...workflow, nodes });
};

const unsetNodeParams = (workflow, args) => {
  const nodeId = args.nodeId;
  if (!nodeId) throw new Error('Provide --node-id for param unset');
  const keys = args.keys ?? [];
  if (!keys.length) throw new Error('Provide --key values to remove');
  const target = ensureNode(workflow.nodes, nodeId);
  const nextParams = Object.keys(target.parameters ?? {}).reduce((acc, key) => {
    if (keys.includes(key)) return acc;
    return { ...acc, [key]: target.parameters[key] };
  }, {});
  const nodes = workflow.nodes.map((node) => (node.id === nodeId ? { ...node, parameters: nextParams } : node));
  return normalizeOrThrow({ ...workflow, nodes });
};
const composeWorkflow = (args) => {
  if (!args.nodes || !args.nodes.length) throw new Error('Add at least one --node (type:name or id:type:name)');
  const nodes = args.nodes.map((token, index) => parseNodeToken(token, index));
  const nodesWithParams = applyParams(nodes, args.params ?? []).map((node) => {
    if (!node.parameters || node.parameters.headers === undefined) return node;
    const headers = toHeaders(node.parameters.headers);
    return { ...node, parameters: { ...node.parameters, headers } };
  });
  const connections = (args.connections ?? []).map((token) => parseConnectionToken(token));
  const active = args.inactive ? false : Boolean(args.active);
  const workflow = { nodes: nodesWithParams, connections, active, settings: {} };
  const parsed = workflowSchema.safeParse(workflow);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')} -> ${issue.message}`)
      .join('\n  ');
    throw new Error(`Invalid workflow:\n  ${details}`);
  }
  const normalized = normalizeWorkflow(parsed.data);
  return { workflow: normalized };
};

const printTools = () => {
  console.log('Available node types:');
  console.log('- trigger: manual start; parameters: (any)');
  console.log('- webhook: external POST trigger; parameters: secret, signatureHeader, timestampHeader, toleranceSeconds, idempotencyHeader, idempotencyTtlSeconds, maxBodyBytes');
  console.log('- schedule: cron-based trigger; parameters: cron');
  console.log('- loop: repeat runs; parameters: mode, maxIterations, intervalMs, initialDelayMs, stopField, stopValue, stopValues, stopTimeoutSeconds, stopExpression, includeOutput, continueOnError');
  console.log('- action: merge parameters into payload; parameters: any key/value');
  console.log('- condition: branch from if/else code; parameters: logic (if/else blocks) or predicate (true/false)');
  console.log('- http: call external APIs; parameters: url, method, headers, body, timeoutMs, retries, retryDelayMs, retryOn, splitResponseItems, expectJson, expectStatus');
  console.log('- llm: call chat completion APIs; parameters: url, method, model, prompt, system, apiKey, headers, temperature, topP, maxTokens, responsePath, timeoutMs, retries, retryDelayMs, minOutputChars, maxOutputChars, splitChoices, body, messages, usePrompt');
  console.log('- plan: turn text or preset content into ordered steps; parameters: title, plan, steps, sourcePath, delimiter, maxSteps');
  console.log('- end: terminal node; parameters: none');
  console.log('Connection format: sourceHandle defaults to out-1, targetHandle defaults to in-1; condition logic produces out-branch-* handles (predicate fallback exposes out-true/out-false).');
};

const printWorkflow = (record) => {
  console.log(`Workflow ${record.id}: ${record.name}`);
  console.log(`Active: ${record.workflow.active ? 'yes' : 'no'}`);
  console.log('Nodes:');
  record.workflow.nodes.forEach((node) => {
    console.log(`- ${node.id} [${node.type}] ${node.name}`);
  });
  if (record.workflow.connections.length) {
    console.log('Connections:');
    record.workflow.connections.forEach((conn) => {
      console.log(`- ${conn.source} (${conn.sourceHandle}) -> ${conn.target} (${conn.targetHandle})`);
    });
  }
};

const printExecution = (execution) => {
  console.log(`Execution ${execution.id} (${execution.status})`);
  if (execution.error) console.log(`Error: ${execution.error}`);
  const final = execution.finalOutput ?? null;
  if (final) {
    console.log('Final output:');
    console.log(JSON.stringify(final, null, 2));
  }
};

const pollExecution = async (api, executionId, token, seen = new Map(), quiet) => {
  const execution = await fetchJson(`${api}/api/executions/${executionId}`, undefined, token);
  const updates = stateDiff(execution.nodeStates ?? {}, seen);
  if (!quiet) updates.forEach((line) => console.log(`- ${line}`));
  const done = execution.status === 'completed' || execution.status === 'failed';
  if (done) return execution;
  await delay(1200);
  return pollExecution(api, executionId, token, seen, quiet);
};

const startExecution = async (api, workflowId, input, token, quiet) => {
  const body = input === undefined ? '{}' : JSON.stringify({ input });
  const result = await fetchJson(
    `${api}/api/workflows/${workflowId}/execute`,
    {
      method: 'POST',
      body,
    },
    token,
  );
  if (!quiet) console.log(`Started execution ${result.executionId}`);
  return result.executionId;
};

const signWebhookBody = (secret, payload, timestamp) => {
  const hmac = createHmac('sha256', secret);
  hmac.update(`${timestamp}.${payload}`);
  return `v1=${hmac.digest('hex')}`;
};

const selectWebhookNode = (workflow, nodeId) => {
  const webhookNodes = workflow.nodes.filter((node) => node.type === 'webhook');
  if (!webhookNodes.length) throw new Error('Workflow has no webhook nodes');
  if (nodeId) {
    const match = webhookNodes.find((node) => node.id === nodeId);
    if (match) return match;
    throw new Error(`Webhook node not found: ${nodeId}`);
  }
  if (webhookNodes.length === 1) return webhookNodes[0];
  throw new Error('Provide --node-id to pick a webhook node when multiple exist');
};

const sendSignedWebhook = async ({
  url,
  secret,
  signatureHeader,
  timestampHeader,
  idHeader,
  payload,
  eventId,
  token,
}) => {
  const timestamp = Date.now().toString();
  const body = JSON.stringify(payload ?? {});
  const signature = signWebhookBody(secret, body, timestamp);
  const headers = {
    'content-type': 'application/json',
    [signatureHeader]: signature,
    [timestampHeader]: timestamp,
  };
  if (idHeader) headers[idHeader] = eventId ?? randomUUID();
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(url, { method: 'POST', headers, body });
  const text = await response.text();
  const parsed =
    text.trim() === ''
      ? {}
      : (() => {
          try {
            return JSON.parse(text);
          } catch {
            return { raw: text };
          }
        })();
  return { status: response.status, ok: response.ok, body: parsed };
};

const handleWorkflowPush = async (args) => {
  if (!args.file) throw new Error('Provide --file for the workflow payload');
  const ctx = buildContext(args);
  const source = await loadWorkflowSource(args);
  const workflowId = args.workflowId ?? source.id ?? ctx.workflowId;
  const workflow = applyActiveFlag(source.workflow, args);
  const name = args.name ?? source.name ?? 'Headless workflow';
  await ensureBackendReady(ctx.api, ctx.token);
  const saved = await saveWorkflowRecord(ctx.api, workflowId, { name, workflow }, ctx.token);
  if (args.json && !args.run) {
    console.log(JSON.stringify({ workflow: saved }, null, 2));
    return saved;
  }
  if (!args.json) console.log(`Saved workflow ${saved.id} (${saved.name})`);
  if (!args.run) return saved;
  const input = await readInput(args.input);
  const executionId = await startExecution(ctx.api, saved.id, input, ctx.token, args.json);
  if (args.poll === false) {
    if (args.json) console.log(JSON.stringify({ workflow: saved, execution: { id: executionId, status: 'pending' } }, null, 2));
    return saved;
  }
  const execution = await pollExecution(ctx.api, executionId, ctx.token, new Map(), args.json);
  if (args.json) {
    console.log(JSON.stringify({ workflow: saved, execution }, null, 2));
    return saved;
  }
  printExecution(execution);
  return saved;
};

const handleWorkflowPull = async (args) => {
  const ctx = buildContext(args);
  if (!ctx.workflowId) throw new Error('Provide --workflow to pull');
  await ensureBackendReady(ctx.api, ctx.token);
  const record = await fetchJson(`${ctx.api}/workflows/${ctx.workflowId}`, undefined, ctx.token);
  const output = { id: record.id, name: record.name, workflow: record.workflow };
  if (args.outFile) {
    const outPath = path.resolve(process.cwd(), args.outFile);
    await fs.promises.writeFile(outPath, JSON.stringify(output, null, 2));
    console.log(`Wrote workflow to ${outPath}`);
    return;
  }
  if (args.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }
  printWorkflow(output);
};

const handleRunStart = async (args) => {
  const ctx = buildContext(args);
  const workflowId = ctx.workflowId;
  if (!workflowId) throw new Error('Provide --workflow to run');
  await ensureBackendReady(ctx.api, ctx.token);
  const input = await readInput(args.input);
  const executionId = await startExecution(ctx.api, workflowId, input, ctx.token, args.json);
  if (args.poll === false) {
    if (args.json) console.log(JSON.stringify({ execution: { id: executionId, status: 'pending' } }, null, 2));
    return;
  }
  const execution = await pollExecution(ctx.api, executionId, ctx.token, new Map(), args.json);
  if (args.json) {
    console.log(JSON.stringify({ execution }, null, 2));
    return;
  }
  printExecution(execution);
};

const handleExecutionShow = async (args) => {
  const ctx = buildContext(args);
  const executionId = args.executionId;
  if (!executionId) throw new Error('Provide --execution to show');
  await ensureBackendReady(ctx.api, ctx.token);
  const execution = await fetchJson(`${ctx.api}/api/executions/${executionId}`, undefined, ctx.token);
  if (args.json) {
    console.log(JSON.stringify(execution, null, 2));
    return;
  }
  printExecution(execution);
};

const handleExecutionList = async (args) => {
  const ctx = buildContext(args);
  const workflowId = ctx.workflowId;
  if (!workflowId) throw new Error('Provide --workflow for executions list');
  await ensureBackendReady(ctx.api, ctx.token);
  const executions = await fetchJson(`${ctx.api}/api/workflows/${workflowId}/executions`, undefined, ctx.token);
  const list = Number.isFinite(args.limit) ? executions.slice(0, args.limit) : executions;
  if (args.json) {
    console.log(JSON.stringify(list, null, 2));
    return;
  }
  if (!list.length) {
    console.log('No executions found');
    return;
  }
  list.forEach((row) => {
    const finished = row.finishedAt ?? 'in-progress';
    const error = row.error ? ` :: error: ${row.error}` : '';
    console.log(`${row.id} :: ${row.status} :: ${finished}${error}`);
  });
};

const handleWebhookTest = async (args) => {
  const ctx = buildContext(args);
  const source = await loadWorkflowSource(args);
  const workflowId = args.workflowId ?? source.id ?? ctx.workflowId;
  if (!workflowId) throw new Error('Provide --workflow for webhook test');
  await ensureBackendReady(ctx.api, ctx.token);
  const webhookNode = selectWebhookNode(source.workflow, args.nodeId);
  const params = webhookNode.parameters ?? {};
  const secret = typeof params.secret === 'string' ? params.secret : '';
  if (!secret.trim()) throw new Error('Webhook secret missing on node');
  const signatureHeader =
    typeof params.signatureHeader === 'string' && params.signatureHeader.trim()
      ? params.signatureHeader
      : 'x-workflowing-signature';
  const timestampHeader =
    typeof params.timestampHeader === 'string' && params.timestampHeader.trim()
      ? params.timestampHeader
      : 'x-workflowing-timestamp';
  const idHeader =
    typeof params.idempotencyHeader === 'string' && params.idempotencyHeader.trim()
      ? params.idempotencyHeader
      : 'x-workflowing-id';
  const count = Number.isInteger(args.count) && args.count > 0 ? args.count : 1;
  const concurrency =
    Number.isInteger(args.concurrency) && args.concurrency > 0
      ? Math.min(args.concurrency, count)
      : Math.min(5, count);
  const delayMs = Number.isFinite(args.delay) && args.delay ? Math.max(0, args.delay) : 0;
  const basePayload = args.input ? await readInput(args.input) : { query: 'cli-webhook', source: 'headless' };
  const url = `${ctx.api}/api/triggers/${workflowId}/webhook${webhookNode.id ? `?nodeId=${webhookNode.id}` : ''}`;
  const indices = Array.from({ length: count }, (_, idx) => idx);
  const results = [];
  const runIndex = async (index) => {
    const payload = { ...basePayload, traceId: `${Date.now()}-${index}` };
    const res = await sendSignedWebhook({
      url,
      secret,
      signatureHeader,
      timestampHeader,
      idHeader,
      payload,
      eventId: `${randomUUID()}-${index}`,
      token: ctx.token,
    }).catch((err) => ({
      ok: false,
      status: 0,
      body: { error: err instanceof Error ? err.message : String(err) },
    }));
    results.push({ index, ...res });
    if (delayMs) await delay(delayMs);
  };
  const runWorker = async (offset) => {
    const subset = indices.filter((_, idx) => idx % concurrency === offset);
    for (const index of subset) {
      await runIndex(index);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, (_, offset) => runWorker(offset)));
  const okCount = results.filter((row) => row.ok).length;
  const dupCount = results.filter((row) => row.body && row.body.duplicate).length;
  const fail = results.filter((row) => !row.ok);
  if (args.json) {
    console.log(
      JSON.stringify(
        {
          url,
          workflowId,
          nodeId: webhookNode.id,
          count,
          concurrency,
          delayMs,
          ok: okCount,
          duplicates: dupCount,
          results,
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(`Webhook burst -> ${okCount}/${count} ok (${dupCount} duplicates) to ${url}`);
  if (fail.length) {
    fail.slice(0, 3).forEach((row) => {
      const details =
        row.body && typeof row.body === 'object' ? row.body.message ?? row.body.error ?? JSON.stringify(row.body) : '';
      const suffix = details ? ` :: ${details}` : '';
      console.log(`- [${row.index}] status ${row.status}${suffix}`);
    });
  }
};

const handleConfigSet = (args) => {
  const cfg = readConfig();
  const next = { ...cfg };
  if (args.api) next.api = args.api;
  if (args.token) next.token = args.token;
  if (args.workflowId) next.workflowId = args.workflowId;
  writeConfig(next);
  console.log(`Saved config to ${configPath}`);
};

const handleConfigGet = () => {
  const cfg = readConfig();
  if (!Object.keys(cfg).length) {
    console.log('No config set');
    return;
  }
  console.log(JSON.stringify(cfg, null, 2));
};

const printLegacyNotice = (legacy, next) => {
  console.log(`Deprecated: "${legacy}" will be replaced by "${next}".`);
};

const handleSave = async (args) => {
  printLegacyNotice('save', 'workflow push');
  await handleWorkflowPush(args);
};

const handleRun = async (args) => {
  printLegacyNotice('run', 'run start');
  await handleRunStart(args);
};

const handleList = async (args) => {
  const ctx = buildContext(args);
  await ensureBackendReady(ctx.api, ctx.token);
  const list = await fetchJson(`${ctx.api}/workflows`, undefined, ctx.token);
  if (args.json) {
    console.log(JSON.stringify(list, null, 2));
    return;
  }
  if (!list.length) {
    console.log('No workflows found');
    return;
  }
  list.forEach((row) => console.log(`${row.id} :: ${row.name} (updated ${row.updatedAt})`));
};

const handleShow = async (args) => {
  const ctx = buildContext(args);
  if (!ctx.workflowId) throw new Error('Provide --workflow to show');
  await ensureBackendReady(ctx.api, ctx.token);
  const record = await fetchJson(`${ctx.api}/workflows/${ctx.workflowId}`, undefined, ctx.token);
  if (args.json) {
    console.log(JSON.stringify(record, null, 2));
    return;
  }
  printWorkflow(record);
};

const handleBlocksList = async (args) => {
  const ctx = buildContext(args);
  await ensureBackendReady(ctx.api, ctx.token);
  const list = await fetchBlocks(ctx.api, ctx.token);
  if (args.json) {
    console.log(JSON.stringify(list, null, 2));
    return;
  }
  if (!list.length) {
    console.log('No blocks available');
    return;
  }
  list.forEach((item) => {
    const tags = (item.tags ?? []).length ? ` [${item.tags.join(', ')}]` : '';
    const state = item.active ? 'active' : 'inactive';
    console.log(`${item.id}: ${item.name}${tags} (${item.nodes} nodes, ${item.connections} links, ${state})`);
  });
};

const handleBlockApply = async (args) => {
  const ctx = buildContext(args);
  const blockId = args.blockId ?? args.subcommand;
  if (!blockId) throw new Error('Provide --block <id> to add');
  await ensureBackendReady(ctx.api, ctx.token);
  const raw = await fetchBlock(ctx.api, blockId, ctx.token);
  const block = remapBlockWorkflow(raw);
  const baseInfo = args.file || args.workflowId ? await loadWorkflowSource(args) : null;
  const baseWorkflow = baseInfo?.workflow ?? { nodes: [], connections: [], active: false, settings: {} };
  const merged = mergeBlock(baseWorkflow, block.workflow);
  const workflow = applyActiveFlag(merged, args);
  const name = args.name ?? baseInfo?.name ?? block.name ?? 'Block workflow';

  if (args.outFile) {
    const outPath = path.resolve(process.cwd(), args.outFile);
    const payload =
      baseInfo && baseInfo.wrapper
        ? { ...baseInfo.raw, id: baseInfo.id ?? block.id, name, workflow }
        : { id: baseInfo?.id ?? block.id, name, workflow };
    await fs.promises.writeFile(outPath, JSON.stringify(payload, null, 2));
    console.log(`Wrote block workflow to ${outPath}`);
  }

  let saved = null;
  if (baseInfo?.source === 'file' && !args.outFile) {
    saved = await persistWorkflowSource(baseInfo, workflow, name);
  }

  const shouldSaveRemote = baseInfo?.source === 'remote' || args.save || args.run;
  if (shouldSaveRemote) {
    const targetId = baseInfo?.id ?? ctx.workflowId;
    saved = await saveWorkflowRecord(ctx.api, targetId, { name, workflow }, ctx.token);
    if (!args.json && !args.run) console.log(`Saved workflow ${saved.id} (${saved.name})`);
  }

  if (args.run) {
    if (!saved?.id) throw new Error('Save the workflow before running (use --save or provide --workflow)');
    const input = await readInput(args.input);
    const executionId = await startExecution(ctx.api, saved.id, input, ctx.token, args.json);
    if (args.poll === false) {
      if (args.json) {
        console.log(JSON.stringify({ workflow: saved, execution: { id: executionId, status: 'pending' } }, null, 2));
      }
      return;
    }
    const execution = await pollExecution(ctx.api, executionId, ctx.token, new Map(), args.json);
    if (args.json) {
      console.log(JSON.stringify({ workflow: saved, execution }, null, 2));
      return;
    }
    printExecution(execution);
    return;
  }

  if (args.json) {
    const payload = saved ?? { id: baseInfo?.id ?? block.id, name, workflow };
    console.log(JSON.stringify({ workflow: payload }, null, 2));
    return;
  }

  if (!args.outFile && !saved) {
    printWorkflow({ id: saved?.id ?? baseInfo?.id ?? block.id, name, workflow });
  }
};

const handleCompose = async (args) => {
  const { workflow } = composeWorkflow(args);
  const ctx = buildContext(args);
  if (args.outFile) {
    const outPath = path.resolve(process.cwd(), args.outFile);
    await fs.promises.writeFile(outPath, JSON.stringify(workflow, null, 2));
    console.log(`Wrote workflow JSON to ${outPath}`);
  }
  const shouldSave = args.save || args.run;
  if (!shouldSave) {
    if (!args.outFile) {
      console.log(JSON.stringify(workflow, null, 2));
    }
    return;
  }
  await ensureBackendReady(ctx.api, ctx.token);
  const saved = await saveWorkflowRecord(
    ctx.api,
    ctx.workflowId,
    {
      name: args.name ?? 'Headless workflow',
      workflow,
    },
    ctx.token,
  );
  if (args.json && !args.run) {
    console.log(JSON.stringify({ workflow: saved }, null, 2));
    return;
  }
  if (!args.json) console.log(`Saved workflow ${saved.id} (${saved.name})`);
  if (!args.run) return;
  const input = await readInput(args.input);
  const executionId = await startExecution(ctx.api, saved.id, input, ctx.token, args.json);
  if (args.poll === false) {
    if (args.json) console.log(JSON.stringify({ workflow: saved, execution: { id: executionId, status: 'pending' } }, null, 2));
    return;
  }
  const execution = await pollExecution(ctx.api, executionId, ctx.token, new Map(), args.json);
  if (args.json) {
    console.log(JSON.stringify({ workflow: saved, execution }, null, 2));
    return;
  }
  printExecution(execution);
};

const handleHealth = async (args) => {
  const ctx = buildContext(args);
  const health = await fetchHealth(ctx.api, ctx.token);
  const env = envReport(ctx.api);
  const cfg = readConfig();
  const configInfo = {
    path: configPath,
    exists: fs.existsSync(configPath),
    api: cfg.api ?? null,
    token: cfg.token ? 'set' : null,
    workflowId: cfg.workflowId ?? null,
    resolvedWorkflowId: ctx.workflowId ?? null,
  };
  const workflowSummary = configInfo.resolvedWorkflowId
    ? await fetchJson(`${ctx.api}/workflows/${configInfo.resolvedWorkflowId}`, undefined, ctx.token)
        .then((record) => ({ id: record.id, name: record.name, active: record.workflow.active }))
        .catch((err) => ({
          id: configInfo.resolvedWorkflowId,
          error: err instanceof Error ? err.message : String(err),
        }))
    : null;
  const execution = args.run
    ? await (async () => {
        if (!configInfo.resolvedWorkflowId) throw new Error('Provide --workflow (or config default) to run a health execution');
        const input = await readInput(args.input);
        const executionId = await startExecution(ctx.api, configInfo.resolvedWorkflowId, input, ctx.token, args.json);
        if (args.poll === false) return { id: executionId, status: 'pending' };
        return pollExecution(ctx.api, executionId, ctx.token, new Map(), args.json);
      })()
    : null;
  const payload = {
    api: ctx.api,
    status: health.status,
    ok: health.ok,
    database: health.database,
    queue: health.queue,
    issues: health.issues,
    env,
    config: configInfo,
    workflow: workflowSummary,
    execution: execution ?? undefined,
  };
  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  console.log(`Backend: ${ctx.api}`);
  console.log(`Status: ${health.status}`);
  console.log(`Database: ${health.database ? 'ok' : 'down'}`);
  console.log(`Queue: ${health.queue ? 'ok' : 'down'}`);
  if (health.issues.length) console.log(`Issues: ${health.issues.join(', ')}`);
  console.log('Environment:');
  console.log(`- API base (flag): ${env.apiBase}`);
  console.log(`- API base (WORKFLOWING_API): ${env.envApi ?? 'not set'}`);
  console.log(`- Backend .env: ${env.backendEnvFound ? env.backendEnvPath : 'missing (apps/backend/.env)'}`);
  if (env.backendEnvKeys.length) console.log(`- Backend .env keys: ${env.backendEnvKeys.join(', ')}`);
  console.log(`- PORT: ${env.port ?? 'not set'}`);
  console.log(`- DATABASE_URL: ${env.databaseUrl ?? 'not set'}`);
  console.log(`- REDIS_URL: ${env.redisUrl ?? 'not set'}`);
  console.log('Config:');
  console.log(`- RC file: ${configInfo.exists ? configInfo.path : 'missing'}`);
  if (configInfo.api) console.log(`- Saved api: ${configInfo.api}`);
  if (configInfo.token) console.log('- Saved token: set');
  if (configInfo.workflowId) console.log(`- Saved workflow: ${configInfo.workflowId}`);
  console.log(`- Default workflow: ${configInfo.resolvedWorkflowId ?? 'not set'}`);
  if (workflowSummary) {
    if (workflowSummary.error) console.log(`Workflow lookup: ${workflowSummary.id} -> ${workflowSummary.error}`);
    if (!workflowSummary.error) {
      console.log(`Workflow lookup: ${workflowSummary.id} (${workflowSummary.name}) active=${workflowSummary.active ? 'yes' : 'no'}`);
    }
  }
  if (execution && args.poll !== false) printExecution(execution);
};

const handleNodeAdd = async (args) => {
  const info = await loadWorkflowSource(args);
  const nextWorkflow = addNode(info.workflow, args);
  await persistWorkflowSource(info, nextWorkflow, info.name);
};

const handleNodeUpdate = async (args) => {
  const info = await loadWorkflowSource(args);
  const nextWorkflow = updateNode(info.workflow, args);
  await persistWorkflowSource(info, nextWorkflow, info.name);
};

const handleNodeRemove = async (args) => {
  const info = await loadWorkflowSource(args);
  const nextWorkflow = removeNode(info.workflow, args);
  await persistWorkflowSource(info, nextWorkflow, info.name);
};

const handleNodeConnect = async (args) => {
  const info = await loadWorkflowSource(args);
  const nextWorkflow = connectNodes(info.workflow, args);
  await persistWorkflowSource(info, nextWorkflow, info.name);
};

const handleNodeDisconnect = async (args) => {
  const info = await loadWorkflowSource(args);
  const nextWorkflow = disconnectNodes(info.workflow, args);
  await persistWorkflowSource(info, nextWorkflow, info.name);
};

const handleNodeParamSet = async (args) => {
  const info = await loadWorkflowSource(args);
  const nextWorkflow = setNodeParams(info.workflow, args);
  await persistWorkflowSource(info, nextWorkflow, info.name);
};

const handleNodeParamUnset = async (args) => {
  const info = await loadWorkflowSource(args);
  const nextWorkflow = unsetNodeParams(info.workflow, args);
  await persistWorkflowSource(info, nextWorkflow, info.name);
};

const printHelp = () => {
  console.log(`Headless workflow runner (CLI)

Usage:
  node packages/workflow/run.mjs workflow list
  node packages/workflow/run.mjs workflow pull --workflow <id> [--out ./flow.json] [--json]
  node packages/workflow/run.mjs workflow push --file ./workflow.json [--workflow <id>] [--name "My flow"] [--active|--inactive] [--run] [--input ./input.json] [--json]
  node packages/workflow/run.mjs run start --workflow <id> [--input ./input.json] [--no-poll] [--json]
  node packages/workflow/run.mjs blocks list
  node packages/workflow/run.mjs blocks add --block <id> [--workflow <id> | --file ./workflow.json] [--out ./flow.json] [--save] [--run] [--name "My flow"]
  node packages/workflow/run.mjs execution list --workflow <id> [--json]
  node packages/workflow/run.mjs execution show --execution <id> [--json]
  node packages/workflow/run.mjs webhook test --workflow <id> [--node-id webhook-1] [--count 25] [--concurrency 5] [--delay 50] [--input ./payload.json] [--json]
  node packages/workflow/run.mjs health check [--workflow <id>] [--run] [--input ./input.json] [--json]
  node packages/workflow/run.mjs config set [--api ${defaultApi}] [--token xxx] [--workflow <id>]
  node packages/workflow/run.mjs config get
  node packages/workflow/run.mjs compose --node trigger:Trigger --node http:CallAPI --connect node-1->node-2 --out ./flow.json [--save] [--run] [--input ./input.json] [--json]
  node packages/workflow/run.mjs tools
  node packages/workflow/run.mjs node add --file ./workflow.json --type http --name "Call API" [--node-id http-2] [--after trigger-1]
  node packages/workflow/run.mjs node update --file ./workflow.json --node-id http-1 [--name "New name"] [--type http]
  node packages/workflow/run.mjs node remove --file ./workflow.json --node-id http-1
  node packages/workflow/run.mjs node connect --file ./workflow.json --from trigger-1 --to http-1 [--source-handle out-1] [--target-handle in-1]
  node packages/workflow/run.mjs node disconnect --file ./workflow.json --from trigger-1 --to http-1
  node packages/workflow/run.mjs node param set --file ./workflow.json --node-id http-1 --param url=https://example.com
  node packages/workflow/run.mjs node param unset --file ./workflow.json --node-id http-1 --key url

Flags:
  --file, -f          Path to workflow JSON (workflow or {id,name,workflow})
  --workflow, -w      Workflow id to load/run/save
  --execution, -e     Execution id for execution show
  --node-id           Node id (webhook test selection; node updates)
  --name, -n          Name for saves (defaults to "Headless workflow")
  --input, -i         JSON string, file path, or "-" to read stdin for execution input
  --run               Save then immediately run (workflow push, compose, health with --workflow)
  --block             Block template id for "blocks add"
  --no-poll           Do not wait for execution to finish; just start it
  --active            Force workflow.active true before saving
  --inactive          Force workflow.active false before saving
  --out               Write workflow JSON to this path
  --count             How many webhook calls to send (webhook test)
  --concurrency       How many concurrent webhook senders (webhook test)
  --delay             Delay in ms between webhook sends per worker (webhook test)
  --node              Define a node (repeatable). Format: type:name or id:type:name
  --connect           Define a connection (repeatable). Format: source->target or source:out-handle->target:in-handle
  --param             Attach a parameter (repeatable). Format: node.key=value (value can be JSON/number/bool/string)
  --key               Key for param unset (repeatable)
  --save              With compose, also POST to backend
  --json              Print raw JSON payload (list/show/push/compose/run/health/executions)
  --api               Override API base (defaults to ${defaultApi} or config)
  --token             Override API token (Authorization: Bearer)
  --help, -h          Show this help
`);
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  if (!args.command || args.help) {
    printHelp();
    return;
  }
  const cmd = args.command;
  const sub = args.subcommand;
  if (cmd === 'workflow') {
    if (!sub) throw new Error('Provide a workflow subcommand (list, pull, push)');
    if (sub === 'list') {
      await handleList(args);
      return;
    }
    if (sub === 'pull' || sub === 'get' || sub === 'show') {
      await handleWorkflowPull(args);
      return;
    }
    if (sub === 'push' || sub === 'save') {
      await handleWorkflowPush(args);
      return;
    }
    throw new Error(`Unknown workflow subcommand: ${sub}`);
  }
  if (cmd === 'run') {
    if (!sub || sub === 'start') {
      if (!sub) printLegacyNotice('run', 'run start');
      await handleRunStart(args);
      return;
    }
    throw new Error(`Unknown run subcommand: ${sub}`);
  }
  if (cmd === 'execution') {
    if (sub === 'show') {
      await handleExecutionShow(args);
      return;
    }
    if (sub === 'list') {
      await handleExecutionList(args);
      return;
    }
    throw new Error('Provide execution subcommand (list, show)');
  }
  if (cmd === 'webhook') {
    if (!sub || sub === 'test') {
      await handleWebhookTest(args);
      return;
    }
    throw new Error('Unknown webhook subcommand (use "test")');
  }
  if (cmd === 'health') {
    await handleHealth(args);
    return;
  }
  if (cmd === 'blocks' || cmd === 'block') {
    if (!sub || sub === 'list') {
      await handleBlocksList(args);
      return;
    }
    if (sub === 'add' || sub === 'use' || sub === 'pull') {
      await handleBlockApply(args);
      return;
    }
    await handleBlockApply(args);
    return;
  }
  if (cmd === 'node') {
    if (sub === 'add') {
      await handleNodeAdd(args);
      return;
    }
    if (sub === 'update') {
      await handleNodeUpdate(args);
      return;
    }
    if (sub === 'remove') {
      await handleNodeRemove(args);
      return;
    }
    if (sub === 'connect') {
      await handleNodeConnect(args);
      return;
    }
    if (sub === 'disconnect') {
      await handleNodeDisconnect(args);
      return;
    }
    if (sub === 'param') {
      if (args.paramMode === 'set') {
        await handleNodeParamSet(args);
        return;
      }
      if (args.paramMode === 'unset') {
        await handleNodeParamUnset(args);
        return;
      }
      throw new Error('Use node param set|unset');
    }
    throw new Error('Provide node subcommand (add, update, remove, connect, disconnect, param set, param unset)');
  }
  if (cmd === 'config') {
    if (sub === 'set') {
      handleConfigSet(args);
      return;
    }
    handleConfigGet();
    return;
  }
  if (cmd === 'tools') {
    printTools();
    return;
  }
  if (cmd === 'compose') {
    await handleCompose(args);
    return;
  }
  if (cmd === 'save') {
    await handleSave(args);
    return;
  }
  if (cmd === 'list') {
    await handleList(args);
    return;
  }
  if (cmd === 'show') {
    await handleShow(args);
    return;
  }
  throw new Error(`Unknown command: ${cmd}`);
};

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
