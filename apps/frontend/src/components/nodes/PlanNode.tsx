import { Handle, Position, type NodeProps } from 'reactflow';
import { HANDLE_IN, HANDLE_OUT, type NodeData } from '../../types/workflow';

type Props = NodeProps<NodeData>;

const PlanNode = ({ data }: Props) => {
  const status = data.status;
  const params = data.parameters ?? {};
  const titleValue = (params as Record<string, unknown>).title;
  const title = typeof titleValue === 'string' && titleValue.trim() ? titleValue : 'Plan';
  const rawSteps = (params as Record<string, unknown>).steps;
  const steps = Array.isArray(rawSteps) ? rawSteps.slice(0, 3).map((entry) => (typeof entry === 'string' ? entry : '')) : [];
  const preview = steps.filter(Boolean).join(' • ');
  return (
    <div className={`node-card node-plan ${status ? `status-${status}` : ''}`}>
      {status && (
        <div className="node-status-chip">
          <span className={`status-dot status-${status}`} />
          <span className="status-label">{status}</span>
        </div>
      )}
      <div className="node-header">{title}</div>
      <div className="node-body">{data.label}</div>
      {preview && <div className="node-subtext">{preview}</div>}
      <Handle id={HANDLE_IN} type="target" position={Position.Left} />
      <Handle id={HANDLE_OUT} type="source" position={Position.Right} />
    </div>
  );
};

export default PlanNode;
