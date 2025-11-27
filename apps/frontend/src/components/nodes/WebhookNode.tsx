import { Handle, Position, NodeProps } from 'reactflow';
import { HANDLE_OUT, NodeData } from '../../types/workflow';

type Props = NodeProps<NodeData>;

const WebhookNode = ({ data }: Props) => {
  const status = data.status;
  return (
    <div className={`node-card node-webhook ${status ? `status-${status}` : ''}`}>
      {status && (
        <div className="node-status-chip">
          <span className={`status-dot status-${status}`} />
          <span className="status-label">{status}</span>
        </div>
      )}
      <div className="node-header">Webhook</div>
      <div className="node-body">{data.label}</div>
      <Handle id={HANDLE_OUT} type="source" position={Position.Right} />
    </div>
  );
};

export default WebhookNode;
