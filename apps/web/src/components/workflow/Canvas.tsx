'use client';

import '@xyflow/react/dist/style.css';
import { createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import { Background, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps, type ReactFlowInstance } from '@xyflow/react';
import { branchesOf, makesCircle, type WorkflowBranch, type WorkflowDefinition, type WorkflowNode } from '@orchestai/shared/client';
import { StatusBadge } from '../StatusBadge';
import { cx } from '../ui';
import { branchLabel, connect, STEP_INFO } from './steps';

const WIDTH = 224;
const HEIGHT = 84;

type StepData = { step: WorkflowNode; status?: string; problem?: boolean };
const Editable = createContext(false);

const StepNode = memo(function StepNode({ data, selected }: NodeProps<Node<StepData>>) {
  const editable = useContext(Editable);
  const { step, status, problem } = data;
  const info = STEP_INFO[step.type];
  const exits = branchesOf(step);
  const dot = '!h-3.5 !w-3.5 !border-2 !border-white !bg-ocean-600';
  return (
    <div className={cx('relative flex h-full w-full items-center gap-2.5 rounded-xl border bg-white px-3 shadow-card', selected ? 'border-ocean-600 ring-2 ring-ocean-500/30' : problem ? 'border-amber-500' : 'border-slate-300', status === 'skipped' && 'border-dashed')}>
      {step.type !== 'trigger' && <Handle type="target" position={Position.Left} isConnectable={editable} className={dot} />}
      <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg', info.color)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true">
          <path d={info.icon} />
        </svg>
      </span>
      <span className={cx('min-w-0 flex-1', exits.length > 1 && 'pr-12')}>
        <span className="block truncate text-sm font-semibold text-slate-900">{step.name}</span>
        {status ? <StatusBadge status={status} className="mt-0.5 !px-2 !text-[11px]" /> : <span className="block truncate text-xs text-slate-600">{problem ? 'Needs attention' : info.label}</span>}
      </span>
      {exits.map((branch, index) => {
        const top = `${((index + 1) / (exits.length + 1)) * 100}%`;
        return (
          <span key={branch ?? 'next'}>
            {exits.length > 1 && (
              <span className="absolute right-3 -translate-y-1/2 text-[11px] font-medium text-slate-600" style={{ top }}>
                {branchLabel(branch, step.type)}
              </span>
            )}
            <Handle type="source" id={branch ?? 'next'} position={Position.Right} style={{ top }} isConnectable={editable} className={dot} />
          </span>
        );
      })}
    </div>
  );
});
const nodeTypes = { step: StepNode };
const FIT = { padding: '24px', maxZoom: 1 } as const;

export default function WorkflowCanvas({
  definition,
  statuses,
  problems,
  selected,
  layout,
  onSelect,
  onChange,
  onRemove,
}: {
  definition: WorkflowDefinition;
  /** Status of each step in a run. */
  statuses?: Record<string, string>;
  problems?: Set<string>;
  selected: string | null;
  /** A new number shows all steps again. */
  layout?: number;
  onSelect: (id: string | null) => void;
  /** Without it, the canvas is only a picture of the workflow. */
  onChange?: (definition: WorkflowDefinition, options?: { moving?: boolean }) => void;
  onRemove?: (id: string) => void;
}) {
  const [flow, setFlow] = useState<ReactFlowInstance<Node<StepData>> | null>(null);
  useEffect(() => {
    if (!flow || !layout) return;
    const frame = requestAnimationFrame(() => void flow.fitView(FIT));
    return () => cancelAnimationFrame(frame);
  }, [flow, layout]);
  const nodes = useMemo<Array<Node<StepData>>>(
    () =>
      definition.nodes.map((step) => ({
        id: step.id,
        type: 'step',
        position: step.position,
        width: WIDTH,
        height: HEIGHT,
        selected: step.id === selected,
        deletable: step.type !== 'trigger',
        ariaLabel: `${STEP_INFO[step.type].label}: ${step.name}${statuses ? `, ${statuses[step.id]?.replace('_', ' ')}` : ''}${problems?.has(step.id) ? ', needs attention' : ''}`,
        data: { step, status: statuses?.[step.id], problem: problems?.has(step.id) },
      })),
    [definition.nodes, statuses, problems, selected],
  );
  const edges = useMemo<Edge[]>(
    () =>
      definition.edges.map(({ id, source, target, branch }) => {
        const used = statuses?.[source] === 'completed' && statuses[target] !== 'skipped' && statuses[target] !== 'pending';
        const color = used ? '#1279b8' : '#64748b';
        return { id, source, target, sourceHandle: branch ?? 'next', markerEnd: { type: MarkerType.ArrowClosed, color }, style: { stroke: color, strokeWidth: 2 }, focusable: false };
      }),
    [definition.edges, statuses],
  );
  return (
    <Editable.Provider value={Boolean(onChange)}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={FIT}
        onInit={setFlow}
        minZoom={0.2}
        nodesDraggable={Boolean(onChange)}
        nodesConnectable={Boolean(onChange)}
        zoomOnScroll={false}
        preventScrolling={false}
        deleteKeyCode={onChange ? ['Backspace', 'Delete'] : null}
        onNodesChange={(changes) => {
          for (const change of changes) if (change.type === 'select' && change.selected) onSelect(change.id);
          const moved = new Map([...changes].flatMap((change) => (change.type === 'position' && change.position ? [[change.id, change.position] as const] : [])));
          if (moved.size > 0) onChange?.({ ...definition, nodes: definition.nodes.map((node) => ({ ...node, position: moved.get(node.id) ?? node.position })) }, { moving: true });
        }}
        onKeyDown={(event) => {
          // The library drops the focus after Escape. People would start again at the top of the page.
          const step = (event.target as HTMLElement).closest<HTMLElement>('.react-flow__node');
          if (event.key !== 'Escape' || !step) return;
          onSelect(null);
          setTimeout(() => step.focus({ preventScroll: true }), 50);
        }}
        onNodeClick={(_event, node) => onSelect(node.id)}
        onPaneClick={() => onSelect(null)}
        onBeforeDelete={async ({ nodes: gone, edges: lost }) => {
          // The library listens on the whole page. Only a key pressed on the canvas may delete.
          if (!document.activeElement?.closest('.react-flow')) return false;
          // The page decides, so that one deletion is one step back.
          if (gone[0]) onRemove?.(gone[0].id);
          else if (lost[0]) onChange?.({ ...definition, edges: definition.edges.filter(({ id }) => id !== lost[0]!.id) });
          return false;
        }}
        isValidConnection={({ source, target, sourceHandle }) =>
          !makesCircle(definition, source, target) && !definition.edges.some((edge) => edge.source === source && edge.target === target && (edge.branch ?? 'next') === sourceHandle)
        }
        onConnect={({ source, target, sourceHandle }) => onChange?.(connect(definition, source, !sourceHandle || sourceHandle === 'next' ? null : (sourceHandle as WorkflowBranch), target))}
      >
        <Background color="#cbd5e1" gap={20} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </Editable.Provider>
  );
}
