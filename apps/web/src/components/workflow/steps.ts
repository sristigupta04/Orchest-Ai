import {
  branchesOf,
  type WorkflowBranch,
  type WorkflowDefinition,
  type WorkflowNode,
  type WorkflowStepType,
} from '@orchestai/shared/client';

interface StepInfo {
  label: string;
  hint: string;
  /** Classes for the icon. */
  color: string;
  icon: string;
}

const WORK = 'bg-ocean-50 text-ocean-700';
const FLOW = 'bg-slate-100 text-slate-700';
const DATA = 'bg-emerald-50 text-emerald-700';
const PERSON = 'bg-amber-50 text-amber-800';

export const STEP_INFO: Record<WorkflowStepType, StepInfo> = {
  trigger: { label: 'Start', hint: 'By hand, on a schedule or by webhook', color: PERSON, icon: 'M13 3 5 14h6l-1 7 8-11h-6l1-7Z' },
  llm: { label: 'AI text', hint: 'Asks a model once', color: WORK, icon: 'M4 5h16v11H9l-5 4V5Zm4 4h8M8 12h5' },
  agent: { label: 'Agent', hint: 'Runs one of your agents with its tools', color: WORK, icon: 'M12 3v3m-6 3h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm4 5h.01M14 14h.01' },
  planner: { label: 'Agent team', hint: 'Plans the work and runs several agents', color: WORK, icon: 'M12 4v4m0 0H6v4m6-4h6v4M4 12h4v5H4v-5Zm6 0h4v5h-4v-5Zm6 0h4v5h-4v-5Z' },
  tool: { label: 'Tool', hint: 'Runs a built-in or plugin tool', color: DATA, icon: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4 2.5-2.5Z' },
  mcp: { label: 'MCP tool', hint: 'Runs a tool of a connected MCP server', color: DATA, icon: 'M6 4h12v6H6V4Zm0 10h12v6H6v-6Zm3-7h.01M9 17h.01' },
  api: { label: 'API request', hint: 'Calls a web service', color: DATA, icon: 'M8 7l-5 5 5 5m8-10 5 5-5 5M14 5l-4 14' },
  document: { label: 'Knowledge search', hint: 'Finds passages in stored documents', color: DATA, icon: 'M5 3h9l5 5v13H5V3Zm9 0v5h5M8 13h8M8 17h5' },
  memory: { label: 'Memory', hint: 'Reads saved notes or suggests one', color: DATA, icon: 'M6 3h12v18l-6-4-6 4V3Z' },
  approval: { label: 'Approval', hint: 'Waits for the decision of a person', color: PERSON, icon: 'M9 12l2 2 4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z' },
  condition: { label: 'Condition', hint: 'Takes one of two paths', color: FLOW, icon: 'M12 3l9 9-9 9-9-9 9-9Z' },
  parallel: { label: 'Parallel', hint: 'Starts several paths at the same time', color: FLOW, icon: 'M4 12h5m0 0V6h11M9 12v6h11M9 12h11' },
  merge: { label: 'Merge', hint: 'Waits for several paths', color: FLOW, icon: 'M20 12h-5m0 0V6H4m11 6v6H4m11-6H4' },
  delay: { label: 'Delay', hint: 'Waits for some time', color: FLOW, icon: 'M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z' },
  end: { label: 'End', hint: 'Sets the result', color: PERSON, icon: 'M5 21V4h12l-2 4 2 4H5' },
};

export const BRANCH_LABELS: Record<WorkflowBranch | 'next', string> = {
  next: 'Next',
  true: 'Yes',
  false: 'No',
  rejected: 'Rejected',
  error: 'Failed',
};
export const branchLabel = (branch: WorkflowBranch | null, type?: WorkflowStepType) => (branch === null && type === 'approval' ? 'Approved' : BRANCH_LABELS[branch ?? 'next']);

export const connect = (definition: WorkflowDefinition, source: string, branch: WorkflowBranch | null, target: string): WorkflowDefinition => ({
  ...definition,
  edges: [...definition.edges, { id: `${source}:${branch ?? 'next'}>${target}`, source, target, branch }],
});

/** Changing a step can take an exit away. Its connections go too. */
export function replaceStep(definition: WorkflowDefinition, node: WorkflowNode): WorkflowDefinition {
  return {
    nodes: definition.nodes.map((other) => (other.id === node.id ? node : other)),
    edges: definition.edges.filter((edge) => edge.source !== node.id || branchesOf(node).includes(edge.branch)),
  };
}

export const removeStep = (definition: WorkflowDefinition, id: string): WorkflowDefinition => ({
  nodes: definition.nodes.filter((node) => node.id !== id),
  edges: definition.edges.filter(({ source, target }) => source !== id && target !== id),
});

/** Puts each step one column after the last step it waits for. */
export function arrange(definition: WorkflowDefinition): WorkflowDefinition {
  const column = new Map(definition.nodes.map(({ id }) => [id, 0]));
  for (let round = 0; round < definition.nodes.length; round += 1) {
    for (const { source, target } of definition.edges) column.set(target, Math.min(definition.nodes.length, Math.max(column.get(target) ?? 0, (column.get(source) ?? 0) + 1)));
  }
  const size = (index: number) => [...column.values()].filter((value) => value === index).length;
  const tallest = Math.max(...definition.nodes.map(({ id }) => size(column.get(id)!)));
  const used = new Map<number, number>();
  return {
    ...definition,
    nodes: definition.nodes.map((node) => {
      const index = column.get(node.id)!;
      const row = used.get(index) ?? 0;
      used.set(index, row + 1);
      return { ...node, position: { x: index * 290, y: (row + (tallest - size(index)) / 2) * 140 } };
    }),
  };
}

/** Values of earlier steps, as choices for a text field. */
export function valuesOf(node: WorkflowNode): Array<{ label: string; value: string }> {
  const item = (label: string, path: string) => ({ label: `${node.name}: ${label}`, value: `{{${node.id}.${path}}}` });
  if (node.type === 'trigger') return node.config.fields.map((field) => item(field.label, field.name));
  if (node.type === 'llm' && node.config.format === 'json') return node.config.fields.map((field) => item(field, `data.${field}`));
  if (node.type === 'api') return [item('answer', 'data.body'), item('status', 'data.status')];
  if (node.type === 'approval') return [item('note', 'text'), item('person', 'data.approvedBy')];
  if (['condition', 'parallel', 'delay', 'end'].includes(node.type)) return [];
  return [item('result', 'text'), ...(node.onError === 'stop' ? [] : [item('error', 'error')])];
}
