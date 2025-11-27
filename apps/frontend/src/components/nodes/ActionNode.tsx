import { Handle, Position, NodeProps } from 'reactflow';
import { HANDLE_IN, HANDLE_OUT, NodeData } from '../../types/workflow';

type Props = NodeProps<NodeData>;

const ActionNode = ({ data }: Props) => {
  const status = data.status;
  return (
    <div className={`node-card node-action ${status ? `status-${status}` : ''}`}>
      {status && (
        <div className="node-status-chip">
          <span className={`status-dot status-${status}`} />
          <span className="status-label">{status}</span>
        </div>
      )}
      <div className="node-header">Action</div>
      <div className="node-body">{data.label}</div>
      <Handle id={HANDLE_IN} type="target" position={Position.Left} />
      <Handle id={HANDLE_OUT} type="source" position={Position.Right} />
    </div>
  );
};

export default ActionNode;
