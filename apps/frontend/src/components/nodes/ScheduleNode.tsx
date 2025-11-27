import { Handle, Position, NodeProps } from 'reactflow';
import { HANDLE_OUT, NodeData } from '../../types/workflow';

type Props = NodeProps<NodeData>;

const ScheduleNode = ({ data }: Props) => {
  const status = data.status;
  const cron = typeof data.parameters?.cron === 'string' ? data.parameters.cron : 'cron';
  return (
    <div className={`node-card node-schedule ${status ? `status-${status}` : ''}`}>
      {status && (
        <div className="node-status-chip">
          <span className={`status-dot status-${status}`} />
          <span className="status-label">{status}</span>
        </div>
      )}
      <div className="node-header">Schedule</div>
      <div className="node-body">{cron}</div>
      <Handle id={HANDLE_OUT} type="source" position={Position.Right} />
    </div>
  );
};

export default ScheduleNode;
