import { useEffect, useMemo, useState } from 'react';
import { Node } from 'reactflow';
import { API_URL } from '../lib/api';
import { buildConditionHandles } from '../lib/condition';
import { NodeData } from '../types/workflow';

type Props = {
  node?: Node<NodeData>;
  workflowId?: string;
  onUpdate: (id: string, payload: { label: string; parameters: Record<string, unknown> }) => void;
  onDelete: (id: string) => void;
};

const parseStopValue = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  const num = Number(trimmed);
  if (Number.isFinite(num)) return num;
  return trimmed;
};

const NodeInspector = ({ node, workflowId, onUpdate, onDelete }: Props) => {
  const [label, setLabel] = useState('');
  const [parameters, setParameters] = useState('{}');
  const [loopMode, setLoopMode] = useState<'count' | 'until' | 'interval'>('count');
  const [loopMax, setLoopMax] = useState(3);
  const [loopInterval, setLoopInterval] = useState(0);
  const [loopInitialDelay, setLoopInitialDelay] = useState(0);
  const [loopStopField, setLoopStopField] = useState('');
  const [loopStopValue, setLoopStopValue] = useState('');
  const [loopIncludeOutput, setLoopIncludeOutput] = useState(true);
  const [loopContinueOnError, setLoopContinueOnError] = useState(false);
  const [loopStopExpression, setLoopStopExpression] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [logic, setLogic] = useState('');

  const isLoop = node?.type === 'loop';
  const isCondition = node?.type === 'condition';

  const parseResult = useMemo(() => {
    try {
      const parsed = parameters.trim() ? JSON.parse(parameters) : {};
      return { parsed: parsed as Record<string, unknown>, error: undefined as string | undefined };
    } catch (err) {
      return { parsed: undefined, error: err instanceof Error ? err.message : 'Invalid JSON' };
    }
  }, [parameters]);

  const webhookDetails = useMemo(() => {
    if (!node || node.type !== 'webhook') return undefined;
    const params = (parseResult.parsed ?? {}) as Record<string, unknown>;
    const secret = typeof params.secret === 'string' ? params.secret : '';
    const signatureHeader = typeof params.signatureHeader === 'string' ? params.signatureHeader : 'x-workflowing-signature';
    const timestampHeader = typeof params.timestampHeader === 'string' ? params.timestampHeader : 'x-workflowing-timestamp';
    const url = workflowId ? `${API_URL}/api/triggers/${workflowId}/webhook` : undefined;
    return { url, signatureHeader, timestampHeader, hasSecret: Boolean(secret) };
  }, [node, parseResult.parsed, workflowId]);

  const llmDetails = useMemo(() => {
    if (!node || node.type !== 'llm') return undefined;
    const params = (parseResult.parsed ?? {}) as Record<string, unknown>;
    const model = typeof params.model === 'string' ? params.model : 'gpt-4o-mini';
    const url = typeof params.url === 'string' ? params.url : 'https://api.openai.com/v1/chat/completions';
    return { model, url };
  }, [node, parseResult.parsed]);

  const httpDetails = useMemo(() => {
    if (!node || node.type !== 'http') return undefined;
    const params = (parseResult.parsed ?? {}) as Record<string, unknown>;
    const methodValue = params.method;
    const method = typeof methodValue === 'string' && methodValue.trim() ? methodValue.trim().toUpperCase() : 'GET';
    const expectJsonValue = params.expectJson;
    const expectJson = expectJsonValue === undefined ? true : Boolean(expectJsonValue);
    const statusValue = params.expectStatus;
    const statusList = Array.isArray(statusValue) ? statusValue : statusValue === undefined ? [] : [statusValue];
    const codes = statusList
      .map((entry) => (typeof entry === 'string' ? Number(entry) : entry))
      .filter((entry): entry is number => Number.isInteger(entry));
    const expectedStatus = codes.length ? codes.join(', ') : '2xx/ok';
    return { method, expectJson, expectedStatus };
  }, [node, parseResult.parsed]);

  const planDetails = useMemo(() => {
    if (!node || node.type !== 'plan') return undefined;
    const params = (parseResult.parsed ?? {}) as Record<string, unknown>;
    const titleValue = params.title;
    const title = typeof titleValue === 'string' && titleValue.trim() ? titleValue : 'Plan';
    const pathValue = params.sourcePath;
    const sourcePath = typeof pathValue === 'string' && pathValue.trim() ? pathValue : 'text';
    const delimiterValue = params.delimiter;
    const delimiter = typeof delimiterValue === 'string' && delimiterValue.length ? delimiterValue : '\\n';
    const maxValue = params.maxSteps;
    const maxSteps = Number.isFinite(maxValue) ? Number(maxValue) : 10;
    const stepsCount = Array.isArray(params.steps) ? params.steps.length : 0;
    return { title, sourcePath, delimiter, maxSteps, stepsCount };
  }, [node, parseResult.parsed]);

  const conditionHandles = useMemo(() => {
    if (!isCondition) return [];
    const baseParams = node?.data?.parameters ?? {};
    const parsedParams = (parseResult.parsed ?? {}) as Record<string, unknown>;
    const merged = { ...baseParams, ...parsedParams, logic };
    return buildConditionHandles(merged);
  }, [isCondition, logic, node, parseResult.parsed]);

  const loopError = useMemo(() => {
    if (!isLoop) return undefined;
    if (!Number.isFinite(loopMax) || loopMax < 1) return 'Max runs must be at least 1';
    if (!Number.isFinite(loopInterval) || loopInterval < 0) return 'Interval must be 0 or greater';
    if (!Number.isFinite(loopInitialDelay) || loopInitialDelay < 0) return 'Initial delay must be 0 or greater';
    return undefined;
  }, [isLoop, loopInitialDelay, loopInterval, loopMax]);

  useEffect(() => {
    setShowAdvanced(false);
    setLoopMode('count');
    setLoopMax(3);
    setLoopInterval(0);
    setLoopInitialDelay(0);
    setLoopStopField('');
    setLoopStopValue('');
    setLoopIncludeOutput(true);
    setLoopContinueOnError(false);
    setLoopStopExpression('');
    setLogic('');
    if (!node) {
      setLabel('');
      setParameters('{}');
      return;
    }
    setLabel(node.data?.label ?? node.type ?? 'node');
    const params = node.data?.parameters ?? {};
    setParameters(JSON.stringify(params, null, 2));
    const logicValue = params.logic;
    setLogic(typeof logicValue === 'string' ? logicValue : '');
    if (node.type !== 'loop') return;
    const modeValue = typeof params.mode === 'string' ? params.mode : 'count';
    setLoopMode(modeValue === 'until' || modeValue === 'interval' ? modeValue : 'count');
    const maxIterationsValue = params.maxIterations;
    setLoopMax(typeof maxIterationsValue === 'number' ? maxIterationsValue : 3);
    const intervalValue = params.intervalMs;
    setLoopInterval(typeof intervalValue === 'number' ? intervalValue : 0);
    const initialDelayValue = params.initialDelayMs;
    setLoopInitialDelay(typeof initialDelayValue === 'number' ? initialDelayValue : 0);
    const stopFieldValue = params.stopField;
    setLoopStopField(typeof stopFieldValue === 'string' ? stopFieldValue : '');
    const stopValueValue = params.stopValue;
    const stopValueText =
      stopValueValue === undefined
        ? ''
        : typeof stopValueValue === 'string'
          ? stopValueValue
          : String(stopValueValue);
    setLoopStopValue(stopValueText);
    setLoopIncludeOutput(params.includeOutput === false ? false : true);
    setLoopContinueOnError(params.continueOnError === true);
    const expressionValue = params.stopExpression;
    const expression = typeof expressionValue === 'string' ? expressionValue : '';
    setLoopStopExpression(expression);
    setShowAdvanced(Boolean(expression));
  }, [node]);

  if (!node) {
    return (
      <div className="inspector empty">
        <div className="inspector-title">Node details</div>
        <div className="inspector-placeholder">Select a node to edit its config</div>
      </div>
    );
  }

  const handleLoopUpdate = () => {
    const nextLabel = label.trim() || node.type || 'node';
    const max = Number.isFinite(loopMax) && loopMax >= 1 ? loopMax : 1;
    const interval = Number.isFinite(loopInterval) && loopInterval >= 0 ? loopInterval : 0;
    const delay = Number.isFinite(loopInitialDelay) && loopInitialDelay >= 0 ? loopInitialDelay : 0;
    const params: Record<string, unknown> = {
      mode: loopMode,
      maxIterations: max,
      intervalMs: interval,
      initialDelayMs: delay,
      includeOutput: loopIncludeOutput,
      continueOnError: loopContinueOnError,
    };
    const stopField = loopStopField.trim();
    const stopValue = parseStopValue(loopStopValue);
    const stopExpression = loopStopExpression.trim();
    if (stopField) params.stopField = stopField;
    if (stopValue !== undefined) params.stopValue = stopValue;
    if (stopExpression) params.stopExpression = stopExpression;
    onUpdate(node.id, { label: nextLabel, parameters: params });
  };

  const handleUpdate = () => {
    if (isLoop) {
      handleLoopUpdate();
      return;
    }
    if (!parseResult.parsed) return;
    const nextLabel = label.trim() || node.type || 'node';
    if (isCondition) {
      const parsedParams = (parseResult.parsed ?? {}) as Record<string, unknown>;
      const params = { ...parsedParams, logic };
      onUpdate(node.id, { label: nextLabel, parameters: params });
      return;
    }
    onUpdate(node.id, { label: nextLabel, parameters: parseResult.parsed });
  };

  const handleDelete = () => {
    onDelete(node.id);
  };

  const updateDisabled = isLoop ? Boolean(loopError) : Boolean(parseResult.error);

  if (isLoop) {
    return (
      <div className="inspector">
        <div className="inspector-title">Loop details</div>
        <div className="inspector-field">
          <label htmlFor="loop-label">Label</label>
          <input
            id="loop-label"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="Loop node label"
          />
        </div>
        <div className="inspector-field">
          <label htmlFor="loop-mode">Mode</label>
          <select id="loop-mode" value={loopMode} onChange={(event) => setLoopMode(event.target.value as 'count' | 'until' | 'interval')}>
            <option value="count">Count (fixed runs)</option>
            <option value="until">Until condition</option>
            <option value="interval">Interval (poll)</option>
          </select>
        </div>
        <div className="inspector-field">
          <label htmlFor="loop-max">Max runs</label>
          <input
            id="loop-max"
            type="number"
            min={1}
            value={loopMax}
            onChange={(event) => setLoopMax(Number(event.target.value))}
          />
        </div>
        <div className="inspector-field">
          <label htmlFor="loop-interval">Interval (ms between runs)</label>
          <input
            id="loop-interval"
            type="number"
            min={0}
            value={loopInterval}
            onChange={(event) => setLoopInterval(Number(event.target.value))}
          />
        </div>
        <div className="inspector-field">
          <label htmlFor="loop-delay">Initial delay (ms before first repeat)</label>
          <input
            id="loop-delay"
            type="number"
            min={0}
            value={loopInitialDelay}
            onChange={(event) => setLoopInitialDelay(Number(event.target.value))}
          />
        </div>
        <div className="inspector-field">
          <label>Stop when field equals value (optional)</label>
          <input
            id="loop-stop-field"
            value={loopStopField}
            onChange={(event) => setLoopStopField(event.target.value)}
            placeholder="body.status"
          />
          <input
            id="loop-stop-value"
            value={loopStopValue}
            onChange={(event) => setLoopStopValue(event.target.value)}
            placeholder="done"
          />
        </div>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={loopIncludeOutput}
            onChange={(event) => setLoopIncludeOutput(event.target.checked)}
          />
          <span>Pass previous output into next iteration</span>
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={loopContinueOnError}
            onChange={(event) => setLoopContinueOnError(event.target.checked)}
          />
          <span>Continue even if prior run failed</span>
        </label>
        <button onClick={() => setShowAdvanced(!showAdvanced)}>
          {showAdvanced ? 'Hide advanced' : 'Advanced (expressions)'}
        </button>
        {showAdvanced && (
          <div className="inspector-field">
            <label htmlFor="loop-stop-expression">Stop expression (optional)</label>
            <textarea
              id="loop-stop-expression"
              value={loopStopExpression}
              onChange={(event) => setLoopStopExpression(event.target.value)}
              rows={4}
              placeholder="{{nodes.http.output.body.done}}"
            />
            <div className="inspector-note">
              Runs re-trigger until the expression resolves truthy. Context supports <code>{'{{nodes.<id>.output}}'}</code>{' '}
              and <code>{'{{input}}'}</code>.
            </div>
          </div>
        )}
        {loopError && <div className="inspector-error">{loopError}</div>}
        <div className="inspector-actions">
          <button className="primary" onClick={handleUpdate} disabled={updateDisabled}>
            Update node
          </button>
          <button className="danger" onClick={handleDelete}>
            Delete node
          </button>
        </div>
      </div>
    );
  }

  if (isCondition) {
    return (
      <div className="inspector">
        <div className="inspector-title">Condition details</div>
        <div className="inspector-field">
          <label htmlFor="condition-label">Label</label>
          <input
            id="condition-label"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="Condition node label"
          />
        </div>
        <div className="inspector-field">
          <label htmlFor="condition-logic">Conditional code</label>
          <textarea
            id="condition-logic"
            value={logic}
            onChange={(event) => setLogic(event.target.value)}
            rows={6}
            placeholder={`if (input?.ok) {\n  // send success\n} else if (item?.retry) {\n  // retry flow\n} else {\n  // stop\n}`}
          />
          <div className="inspector-note">
            Handles follow each <code>if</code>/<code>else if</code>/<code>else</code> block. Use <code>input</code>,{' '}
            <code>item</code>, <code>index</code>, <code>params</code>, and <code>execution</code> in your logic.
          </div>
        </div>
        {conditionHandles.length > 0 && (
          <div className="inspector-field">
            <div className="inspector-note-title">Output handles</div>
            <div className="handle-pill-row">
              {conditionHandles.map((handle) => (
                <span key={handle.id} className="handle-pill">
                  <span className="handle-pill-dot" />
                  <span>{handle.label}</span>
                </span>
              ))}
            </div>
          </div>
        )}
        <div className="inspector-field">
          <label htmlFor="node-params">Parameters (JSON, optional)</label>
          <textarea
            id="node-params"
            value={parameters}
            onChange={(event) => setParameters(event.target.value)}
            rows={6}
          />
          {parseResult.error && <div className="inspector-error">Invalid JSON: {parseResult.error}</div>}
          <div className="inspector-note">Conditional code here overwrites any logic field in JSON parameters.</div>
        </div>
        <div className="inspector-actions">
          <button className="primary" onClick={handleUpdate} disabled={updateDisabled}>
            Update node
          </button>
          <button className="danger" onClick={handleDelete}>
            Delete node
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="inspector">
      <div className="inspector-title">Node details</div>
      <div className="inspector-field">
        <label htmlFor="node-label">Label</label>
        <input
          id="node-label"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="Enter node label"
        />
      </div>
      <div className="inspector-field">
        <label htmlFor="node-params">Parameters (JSON)</label>
        <textarea
          id="node-params"
          value={parameters}
          onChange={(event) => setParameters(event.target.value)}
          rows={6}
        />
        {parseResult.error && <div className="inspector-error">Invalid JSON: {parseResult.error}</div>}
      </div>
      {httpDetails && (
        <div className="inspector-field">
          <div className="inspector-note-title">HTTP call</div>
          <div className="inspector-note">
            Method <code>{httpDetails.method}</code>; expect JSON {httpDetails.expectJson ? 'on' : 'off'}; status guard{' '}
            <code>{httpDetails.expectedStatus}</code>.
          </div>
          <div className="inspector-note">
            HTML/parking responses are treated as failures when JSON is expected so retries and branches see the error path.
          </div>
        </div>
      )}
      {planDetails && (
        <div className="inspector-field">
          <div className="inspector-note-title">Plan extraction</div>
          <div className="inspector-note">
            Title <code>{planDetails.title}</code>, source <code>{planDetails.sourcePath}</code>, keep up to{' '}
            <code>{planDetails.maxSteps}</code> steps, preset steps {planDetails.stepsCount}.
          </div>
          <div className="inspector-note">
            Splits text using <code>{planDetails.delimiter}</code> and trims bullets or numbering automatically.
          </div>
        </div>
      )}
      {llmDetails && (
        <div className="inspector-field">
          <div className="inspector-note-title">LLM call</div>
          <div className="inspector-note">
            Model <code>{llmDetails.model}</code> via <code>{llmDetails.url}</code>
          </div>
          <div className="inspector-note">Uses apiKey param or env LLM_API_KEY / OPENAI_API_KEY.</div>
          <div className="inspector-note">
            Custom payloads supported (method/body/messages); prompt can reference other nodes like{' '}
            <code>{'{{nodes.http.output.body}}'}</code>.
          </div>
        </div>
      )}
      {webhookDetails && (
        <div className="inspector-field">
          <div className="inspector-note-title">Webhook signing</div>
          {webhookDetails.url && <div className="inspector-note">POST {webhookDetails.url}</div>}
          <div className="inspector-note">
            Send signature in <code>{webhookDetails.signatureHeader}</code> with timestamp{' '}
            <code>{webhookDetails.timestampHeader}</code>. {webhookDetails.hasSecret ? 'Secret configured.' : 'Add a secret in parameters.'}
          </div>
        </div>
      )}
      <div className="inspector-actions">
        <button className="primary" onClick={handleUpdate} disabled={updateDisabled}>
          Update node
        </button>
        <button className="danger" onClick={handleDelete}>
          Delete node
        </button>
      </div>
    </div>
  );
};

export default NodeInspector;
