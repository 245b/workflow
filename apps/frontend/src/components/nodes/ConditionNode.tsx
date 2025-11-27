import { Handle, Position, NodeProps } from 'reactflow';
import { HANDLE_IN, NodeData } from '../../types/workflow';
import { buildConditionHandles } from '../../lib/condition';

type Props = NodeProps<NodeData>;

const ConditionNode = ({ data }: Props) => {
  const status = data.status;
  const label = data.label ?? 'Condition';
  const handles = buildConditionHandles(data.parameters);
  const offsets = handles.map((_, index) => `${((index + 1) * 100) / (handles.length + 1)}%`);
  return (
    <div className={`node-card node-condition ${status ? `status-${status}` : ''}`}>
      {status && (
        <div className="node-status-chip">
          <span className={`status-dot status-${status}`} />
          <span className="status-label">{status}</span>
        </div>
      )}
      <div className="node-header">Condition</div>
      <div className="node-body">{label}</div>
      <Handle id={HANDLE_IN} type="target" position={Position.Left} />
      {handles.map((handle, index) => {
        const top = offsets[index];
        return (
          <div key={handle.id}>
            <Handle id={handle.id} type="source" position={Position.Right} style={{ top }} />
            <div className="node-handle-label" style={{ top }}>
              {handle.label}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default ConditionNode;
