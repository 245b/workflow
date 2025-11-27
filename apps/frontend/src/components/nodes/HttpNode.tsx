import { Handle, Position, NodeProps } from 'reactflow';
import { HANDLE_IN, HANDLE_OUT, NodeData } from '../../types/workflow';

type Props = NodeProps<NodeData>;

const HttpNode = ({ data }: Props) => {
  const status = data.status;
  const method = typeof data.parameters?.method === 'string' ? data.parameters.method.toUpperCase() : 'GET';
  const url = typeof data.parameters?.url === 'string' ? data.parameters.url : data.label;
  return (
    <div className={`node-card node-http ${status ? `status-${status}` : ''}`}>
      {status && (
        <div className="node-status-chip">
          <span className={`status-dot status-${status}`} />
          <span className="status-label">{status}</span>
        </div>
      )}
      <div className="node-header">HTTP</div>
      <div className="node-body">
        <strong>{method}</strong> {url}
      </div>
      <Handle id={HANDLE_IN} type="target" position={Position.Left} />
      <Handle id={HANDLE_OUT} type="source" position={Position.Right} />
    </div>
  );
};

export default HttpNode;
