import { z } from 'zod';
import { AGENT_PROVIDERS } from './schemas.js';

/** A workflow is a graph of steps without circles. The web app edits it, the API checks it, the worker runs it. */

export const WORKFLOW_MAX_STEPS = 50;
export const WORKFLOW_PARALLEL_STEPS = 4;
/** The id of the first step. Its fields are used as {{trigger.name}}. */
export const TRIGGER_ID = 'trigger';

const text = (max: number) => z.string().max(max).default('');
const model = { provider: z.enum(AGENT_PROVIDERS).default('auto'), model: text(120) };

export const INPUT_FIELD_TYPES = ['text', 'long_text', 'number', 'boolean'] as const;
const inputField = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, numbers and _'),
  label: z.string().trim().min(1).max(80),
  type: z.enum(INPUT_FIELD_TYPES).default('text'),
  required: z.boolean().default(true),
});
export type WorkflowInputField = z.infer<typeof inputField>;

export const CONDITION_OPERATORS = ['equals', 'not_equals', 'contains', 'not_contains', 'greater', 'less', 'empty', 'not_empty'] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

/** Settings may be incomplete while someone edits. `workflowProblems` says what is missing before publishing. */
const CONFIGS = {
  trigger: z.object({
    kind: z.enum(['manual', 'schedule', 'webhook']).default('manual'),
    fields: z.array(inputField).max(20).default([]),
    cron: text(100),
    timezone: z.string().max(60).default('UTC'),
    /** Values for the fields when a schedule starts the workflow. */
    defaults: z.record(z.union([z.string().max(8000), z.number(), z.boolean()])).default({}),
  }),
  agent: z.object({ agentId: text(64), instructions: text(8000) }),
  planner: z.object({ instructions: text(8000), agentIds: z.array(z.string().max(64)).max(12).default([]) }),
  llm: z.object({
    ...model,
    system: text(8000),
    prompt: text(8000),
    /** "json" makes the model answer with these fields, so that later steps can use them. */
    format: z.enum(['text', 'json']).default('text'),
    fields: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)).max(20).default([]),
  }),
  tool: z.object({ tool: text(64), input: z.record(z.unknown()).default({}) }),
  mcp: z.object({ tool: text(64), input: z.record(z.unknown()).default({}) }),
  api: z.object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
    url: text(2000),
    body: text(20000),
    /** Name of a saved API key of the workspace. */
    key: text(60),
  }),
  condition: z.object({
    match: z.enum(['all', 'any']).default('all'),
    rules: z.array(z.object({ left: text(2000), operator: z.enum(CONDITION_OPERATORS).default('equals'), right: text(2000) })).max(10).default([]),
  }),
  parallel: z.object({}),
  merge: z.object({ wait: z.enum(['all', 'any']).default('all') }),
  memory: z.object({ action: z.enum(['read', 'suggest']).default('read'), content: text(500) }),
  document: z.object({ query: text(500), tags: z.array(z.string().max(40)).max(10).default([]) }),
  approval: z.object({ message: text(2000) }),
  delay: z.object({ minutes: z.number().min(0).max(60 * 24 * 30).default(5) }),
  end: z.object({ result: text(20000), outcome: z.enum(['completed', 'failed']).default('completed') }),
} as const;

export type WorkflowStepType = keyof typeof CONFIGS;
export type WorkflowConfig<T extends WorkflowStepType> = z.infer<(typeof CONFIGS)[T]>;
export const WORKFLOW_STEP_TYPES = Object.keys(CONFIGS) as WorkflowStepType[];
/** These steps run on their own and can be repeated. The others are decided at once by the engine. */
export const WORK_STEP_TYPES = ['agent', 'planner', 'llm', 'tool', 'mcp', 'api', 'document', 'memory', 'approval'] as const satisfies readonly WorkflowStepType[];
export const isWorkStep = (type: string): boolean => (WORK_STEP_TYPES as readonly string[]).includes(type);

const stepBase = {
  id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, numbers and _'),
  name: z.string().trim().min(1).max(80),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }).default({ x: 0, y: 0 }),
  /** Extra tries after a failure. */
  retries: z.number().int().min(0).max(4).default(0),
  retryWaitSeconds: z.number().int().min(0).max(3600).default(10),
  onError: z.enum(['stop', 'continue', 'branch']).default('stop'),
};
const stepSchema = <T extends WorkflowStepType>(type: T) => z.object({ ...stepBase, type: z.literal(type), config: CONFIGS[type] });
const nodeSchema = z.discriminatedUnion('type', [
  stepSchema('trigger'), stepSchema('agent'), stepSchema('planner'), stepSchema('llm'), stepSchema('tool'),
  stepSchema('mcp'), stepSchema('api'), stepSchema('condition'), stepSchema('parallel'), stepSchema('merge'),
  stepSchema('memory'), stepSchema('document'), stepSchema('approval'), stepSchema('delay'), stepSchema('end'),
]);
export type WorkflowNode = z.infer<typeof nodeSchema>;
export type WorkflowNodeOf<T extends WorkflowStepType> = Extract<WorkflowNode, { type: T }>;

export const WORKFLOW_BRANCHES = ['true', 'false', 'rejected', 'error'] as const;
export type WorkflowBranch = (typeof WORKFLOW_BRANCHES)[number];
const edgeSchema = z.object({
  id: z.string().min(1).max(200),
  source: z.string().max(40),
  target: z.string().max(40),
  /** Without a branch, the edge is used when the step worked. */
  branch: z.enum(WORKFLOW_BRANCHES).nullable().default(null),
});
export type WorkflowEdge = z.infer<typeof edgeSchema>;

export const workflowDefinitionSchema = z.object({
  nodes: z.array(nodeSchema).max(WORKFLOW_MAX_STEPS),
  edges: z.array(edgeSchema).max(200),
});
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;

/** The named exits of a step. "ok" is the normal one. */
export function branchesOf(node: WorkflowNode): Array<WorkflowBranch | null> {
  if (node.type === 'end') return [];
  const normal: Array<WorkflowBranch | null> = node.type === 'condition' ? ['true', 'false'] : node.type === 'approval' ? [null, 'rejected'] : [null];
  return isWorkStep(node.type) && node.onError === 'branch' ? [...normal, 'error'] : normal;
}

export function newNode<T extends WorkflowStepType>(type: T, id: string, name: string, position = { x: 0, y: 0 }): WorkflowNodeOf<T> {
  return nodeSchema.parse({ id, type, name, position, config: {} }) as WorkflowNodeOf<T>;
}

/* ---------- Placeholders ---------- */

const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)((?:\.[A-Za-z0-9_-]+|\[\d+\])*)\s*\}\}/g;

/** Finds the step ids used in a text or in a nested value. */
export function referencedSteps(value: unknown): string[] {
  const found = new Set<string>();
  const visit = (item: unknown) => {
    if (typeof item === 'string') for (const match of item.matchAll(PLACEHOLDER)) found.add(match[1]!);
    else if (item && typeof item === 'object') Object.values(item).forEach(visit);
  };
  visit(value);
  return [...found];
}

function lookUp(context: Record<string, unknown>, id: string, path: string): unknown {
  let value: unknown = Object.hasOwn(context, id) ? context[id] : undefined;
  for (const key of path.match(/[^.[\]]+/g) ?? []) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

const asText = (value: unknown): string => (value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value));

/**
 * Fills in placeholders. This only copies values and never runs code.
 * A text that is exactly one placeholder keeps the type of the value, such as a number or a list.
 */
export function fillIn<T>(value: T, context: Record<string, unknown>, show: (text: string, step: string) => string = (item) => item): T {
  const visit = (item: unknown): unknown => {
    if (typeof item === 'string') {
      const whole = new RegExp(`^${PLACEHOLDER.source}$`).exec(item.trim());
      if (whole) {
        const found = lookUp(context, whole[1]!, whole[2]!);
        return typeof found === 'string' || found === undefined ? show(asText(found), whole[1]!) : found;
      }
      return item.replace(PLACEHOLDER, (_match, id: string, path: string) => show(asText(lookUp(context, id, path)), id));
    }
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, visit(entry)]));
    return item;
  };
  return visit(value) as T;
}

export const fillText = (value: string, context: Record<string, unknown>, show?: (text: string, step: string) => string): string => asText(fillIn(value, context, show));

/* ---------- Conditions ---------- */

export function checkRule(left: string, operator: ConditionOperator, right: string): boolean {
  const a = left.trim();
  const b = right.trim();
  const numbers = a !== '' && b !== '' && !Number.isNaN(Number(a)) && !Number.isNaN(Number(b));
  const equal = numbers ? Number(a) === Number(b) : a.toLowerCase() === b.toLowerCase();
  switch (operator) {
    case 'equals': return equal;
    case 'not_equals': return !equal;
    case 'contains': return a.toLowerCase().includes(b.toLowerCase());
    case 'not_contains': return !a.toLowerCase().includes(b.toLowerCase());
    case 'greater': return numbers ? Number(a) > Number(b) : false;
    case 'less': return numbers ? Number(a) < Number(b) : false;
    case 'empty': return a === '' || a === '[]' || a === '{}';
    case 'not_empty': return !(a === '' || a === '[]' || a === '{}');
  }
}

/* ---------- Checks before publishing ---------- */

export interface WorkflowProblem {
  /** Null for problems of the whole workflow. */
  stepId: string | null;
  message: string;
}

/** Steps that always come before the given step. */
export function stepsBefore(definition: WorkflowDefinition, id: string): Set<string> {
  const before = new Set<string>();
  const open = [id];
  while (open.length > 0) {
    const current = open.pop();
    for (const edge of definition.edges) {
      if (edge.target === current && !before.has(edge.source)) {
        before.add(edge.source);
        open.push(edge.source);
      }
    }
  }
  return before;
}

/** True when the new connection would close a circle. */
export function makesCircle(definition: WorkflowDefinition, source: string, target: string): boolean {
  return source === target || stepsBefore(definition, source).has(target);
}

function configProblems(node: WorkflowNode): string[] {
  const missing: string[] = [];
  const need = (value: unknown, message: string) => {
    if (typeof value === 'string' ? !value.trim() : !value) missing.push(message);
  };
  switch (node.type) {
    case 'trigger': {
      if (node.config.kind === 'schedule') need(node.config.cron, 'Enter a schedule.');
      const names = node.config.fields.map(({ name }) => name);
      if (new Set(names).size !== names.length) missing.push('Two input fields have the same name.');
      if (node.config.kind === 'schedule') {
        for (const field of node.config.fields) {
          if (field.required && (node.config.defaults[field.name] ?? '') === '') missing.push(`A schedule needs a value for "${field.label}".`);
        }
      }
      break;
    }
    case 'agent':
      need(node.config.agentId, 'Choose an agent.');
      need(node.config.instructions, 'Write what the agent should do.');
      break;
    case 'planner': need(node.config.instructions, 'Write what the team should do.'); break;
    case 'llm':
      need(node.config.prompt, 'Write a prompt.');
      if (node.config.provider !== 'auto') need(node.config.model, 'Choose a model.');
      if (node.config.format === 'json' && node.config.fields.length === 0) missing.push('Name at least one field for the answer.');
      break;
    case 'tool': need(node.config.tool, 'Choose a tool.'); break;
    case 'mcp': need(node.config.tool, 'Choose a tool of an MCP server.'); break;
    case 'api': need(node.config.url, 'Enter an address.'); break;
    case 'condition': if (node.config.rules.length === 0) missing.push('Add at least one rule.'); break;
    case 'memory': if (node.config.action === 'suggest') need(node.config.content, 'Write the note to suggest.'); break;
    case 'document': need(node.config.query, 'Write what to search for.'); break;
    case 'approval': need(node.config.message, 'Write what the person should decide.'); break;
  }
  return missing;
}

/** Everything that stops a workflow from being published. */
export function workflowProblems(definition: WorkflowDefinition): WorkflowProblem[] {
  const { nodes, edges } = definition;
  const problems: WorkflowProblem[] = [];
  const add = (stepId: string | null, message: string) => problems.push({ stepId, message });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (byId.size !== nodes.length) add(null, 'Two steps have the same reference.');
  const triggers = nodes.filter(({ type }) => type === 'trigger');
  if (triggers.length !== 1 || triggers[0]!.id !== TRIGGER_ID) add(null, 'A workflow needs exactly one trigger.');
  if (!nodes.some(({ type }) => type === 'end')) add(null, 'Add an end step.');

  const reachable = new Set([TRIGGER_ID]);
  for (const open = [TRIGGER_ID]; open.length > 0; ) {
    const current = open.pop();
    for (const { source, target } of edges) {
      if (source === current && !reachable.has(target)) {
        reachable.add(target);
        open.push(target);
      }
    }
  }
  const seen = new Set<string>();
  for (const { source, target, branch } of edges) {
    const from = byId.get(source);
    const to = byId.get(target);
    if (!from || !to) {
      add(from ? source : to ? target : null, 'A connection leads to a step that does not exist.');
      continue;
    }
    if (to.type === 'trigger') add(target, 'Nothing can lead back to the trigger.');
    if (!branchesOf(from).includes(branch)) add(source, 'A connection uses an exit that this step does not have.');
    const key = `${source}>${target}>${branch}`;
    if (seen.has(key)) add(source, `There are two equal connections to "${to.name}".`);
    seen.add(key);
  }
  for (const node of nodes) {
    for (const message of configProblems(node)) add(node.id, message);
    if (!reachable.has(node.id)) add(node.id, 'No connection leads to this step.');
    const before = stepsBefore(definition, node.id);
    if (before.has(node.id)) add(node.id, 'The connections form a circle.');
    for (const branch of branchesOf(node)) {
      // A rejected approval ends the run unless someone connects that exit.
      if (branch === 'rejected') continue;
      if (!edges.some((edge) => edge.source === node.id && edge.branch === branch)) {
        add(node.id, branch ? `Connect the exit "${branch}".` : 'Connect this step to a next step.');
      }
    }
    for (const id of referencedSteps(node.config)) {
      if (!byId.has(id)) add(node.id, `The placeholder {{${id}}} names a step that does not exist.`);
      else if (!before.has(id)) add(node.id, `The placeholder {{${id}}} names a step that does not run before this one.`);
    }
  }
  return problems;
}

/** Checks the values that start a run against the fields of the trigger. */
export function readWorkflowInput(definition: WorkflowDefinition, raw: Record<string, unknown>): { input: Record<string, unknown> } | { problems: string[] } {
  const trigger = definition.nodes.find((node): node is WorkflowNodeOf<'trigger'> => node.type === 'trigger');
  const problems: string[] = [];
  const input: Record<string, unknown> = {};
  for (const { name, label, type, required } of trigger?.config.fields ?? []) {
    let value = raw[name];
    if (type === 'number' && typeof value === 'string' && value.trim()) value = Number(value);
    if (type === 'boolean' && value === undefined) value = false;
    if (value === undefined || value === null || value === '') {
      if (required) problems.push(`Enter "${label}".`);
      continue;
    }
    const fits = type === 'number' ? Number.isFinite(value) : type === 'boolean' ? typeof value === 'boolean' : typeof value === 'string' && value.length <= 20000;
    if (fits) input[name] = value;
    else problems.push(`"${label}" has the wrong kind of value.`);
  }
  return problems.length > 0 ? { problems } : { input };
}

/* ---------- What runs next ---------- */

export type WorkflowStepStatus = 'pending' | 'waiting' | 'running' | 'completed' | 'failed' | 'skipped';
export interface StepState {
  nodeId: string;
  status: WorkflowStepStatus;
  /** The exit that was used. */
  branch: string | null;
}

/** Which pending steps can start, and which can never start any more. */
export function nextSteps(definition: WorkflowDefinition, states: readonly StepState[]): { ready: string[]; skip: string[] } {
  const byId = new Map(states.map((state) => [state.nodeId, state]));
  const edgeState = (edge: WorkflowEdge): 'open' | 'used' | 'dead' => {
    const source = byId.get(edge.source);
    if (!source || source.status === 'skipped' || source.status === 'failed') return 'dead';
    if (source.status !== 'completed') return 'open';
    return source.branch === edge.branch ? 'used' : 'dead';
  };
  const ready: string[] = [];
  const skip: string[] = [];
  for (const node of definition.nodes) {
    if (byId.get(node.id)?.status !== 'pending') continue;
    const incoming = definition.edges.filter(({ target }) => target === node.id).map(edgeState);
    const used = incoming.includes('used');
    const firstIsEnough = node.type === 'merge' && node.config.wait === 'any';
    if (node.type === 'trigger' || (used && (firstIsEnough || !incoming.includes('open')))) ready.push(node.id);
    else if (incoming.every((state) => state === 'dead')) skip.push(node.id);
  }
  return { ready, skip };
}
