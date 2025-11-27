import { Handle, Position, NodeProps } from 'reactflow';
import { HANDLE_IN, NodeData } from '../../types/workflow';

type Props = NodeProps<NodeData>;

const EndNode = ({ data }: Props) => {
  const status = data.status;
  return (
    <div className={`node-card node-end ${status ? `status-${status}` : ''}`}>
      {status && (
        <div className="node-status-chip">
          <span className={`status-dot status-${status}`} />
          <span className="status-label">{status}</span>
        </div>
      )}
      <div className="node-header">End</div>
      <div className="node-body">{data.label}</div>
      <Handle id={HANDLE_IN} type="target" position={Position.Left} />
    </div>
  );
};

export default EndNode;
