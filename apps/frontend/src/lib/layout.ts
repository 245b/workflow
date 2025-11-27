import ELK from 'elkjs/lib/elk.bundled.js';
import { Edge, Node } from 'reactflow';
import { NodeData } from '../types/workflow';

const elk = new ELK({
  workerUrl: '',
});

export const layoutWithElk = async (nodes: Node<NodeData>[], edges: Edge[]) => {
  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.spacing.nodeNode': '40',
      'elk.direction': 'RIGHT',
    },
    children: nodes.map((node) => ({
      id: node.id,
      width: 200,
      height: 80,
    })),
    edges: edges.map((edge) => ({
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
    })),
  } as const;

  const layout = await elk.layout(graph);
  const positions = new Map<string, { x: number; y: number }>();
  layout.children?.forEach((child) => {
    positions.set(child.id, { x: child.x ?? 0, y: child.y ?? 0 });
  });

  return nodes.map((node) => {
    const pos = positions.get(node.id);
    return pos ? { ...node, position: pos, positionAbsolute: pos } : node;
  });
};
