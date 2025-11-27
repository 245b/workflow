import { Handle, Position, NodeProps } from 'reactflow';
import { HANDLE_IN, HANDLE_OUT, NodeData } from '../../types/workflow';

type Props = NodeProps<NodeData>;

const LoopNode = ({ data }: Props) => {
  const status = data.status;
  const params = data.parameters ?? {};
  const modeValue = typeof params.mode === 'string' ? params.mode : 'count';
  const maxIterationsValue = typeof params.maxIterations === 'number' ? params.maxIterations : undefined;
  const intervalValue = typeof params.intervalMs === 'number' ? params.intervalMs : undefined;
  const modeLabel =
    modeValue === 'until' ? 'Until condition' : modeValue === 'interval' ? 'Interval' : 'Count';
  const summaryParts = [
    maxIterationsValue ? `${maxIterationsValue} runs` : undefined,
    intervalValue ? `${intervalValue}ms delay` : undefined,
  ].filter(Boolean);

  return (
    <div className={`node-card node-loop ${status ? `status-${status}` : ''}`}>
      {status && (
        <div className="node-status-chip">
          <span className={`status-dot status-${status}`} />
          <span className="status-label">{status}</span>
        </div>
      )}
      <div className="node-header">Loop</div>
      <div className="node-body">{data.label ?? 'Loop node'}</div>
      <div className="node-subtext">
        {modeLabel} {summaryParts.length ? ` · ${summaryParts.join(' · ')}` : ''}
      </div>
      <Handle id={HANDLE_IN} type="target" position={Position.Left} />
      <Handle id={HANDLE_OUT} type="source" position={Position.Right} />
    </div>
  );
};

export default LoopNode;
