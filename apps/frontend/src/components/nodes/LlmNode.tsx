import { Handle, Position, NodeProps } from 'reactflow';
import { HANDLE_IN, HANDLE_OUT, NodeData } from '../../types/workflow';

type Props = NodeProps<NodeData>;

const LlmNode = ({ data }: Props) => {
  const status = data.status;
  const model = typeof data.parameters?.model === 'string' ? data.parameters.model : 'model';
  const promptValue = typeof data.parameters?.prompt === 'string' ? data.parameters.prompt : '';
  const preview = promptValue.length > 80 ? `${promptValue.slice(0, 80)}...` : promptValue;
  return (
    <div className={`node-card node-llm ${status ? `status-${status}` : ''}`}>
      {status && (
        <div className="node-status-chip">
          <span className={`status-dot status-${status}`} />
          <span className="status-label">{status}</span>
        </div>
      )}
      <div className="node-header">LLM</div>
      <div className="node-body">
        <div>
          <strong>{model}</strong>
        </div>
        {preview && <div className="node-subtext">{preview}</div>}
      </div>
      <Handle id={HANDLE_IN} type="target" position={Position.Left} />
      <Handle id={HANDLE_OUT} type="source" position={Position.Right} />
    </div>
  );
};

export default LlmNode;
