import { describe, expect, it } from 'vitest';
import {
  checkRule,
  defaultToolRegistry,
  TEMPLATE_CATEGORIES,
  WORKFLOW_TEMPLATES,
  workflowDefinitionSchema,
  fillIn,
  fillText,
  makesCircle,
  newNode,
  nextSteps,
  readWorkflowInput,
  workflowProblems,
  type WorkflowBranch,
  type WorkflowDefinition,
  type WorkflowNode,
} from '../src/index.js';
import { nextScheduleTime, scheduleProblem } from '../src/node.js';

const edge = (source: string, target: string, branch: WorkflowBranch | null = null) => ({ id: `${source}-${target}-${branch}`, source, target, branch });
const llm = (id: string, prompt = 'Hi'): WorkflowNode => {
  const node = newNode('llm', id, id);
  node.config.prompt = prompt;
  return node;
};
const simple = (): WorkflowDefinition => ({
  nodes: [newNode('trigger', 'trigger', 'Start'), llm('write', 'About {{trigger.topic}}'), newNode('end', 'end_1', 'End')],
  edges: [edge('trigger', 'write'), edge('write', 'end_1')],
});
const messages = (definition: WorkflowDefinition) => workflowProblems(definition).map(({ stepId, message }) => `${stepId}: ${message}`);

describe('placeholders', () => {
  const context = { trigger: { topic: 'Tea', amount: 3 }, search: { data: { results: [{ title: 'One' }] } } };
  it('fills in values and keeps their type when nothing else is in the text', () => {
    expect(fillText('{{trigger.topic}} x{{ trigger.amount }} {{search.data.results[0].title}}', context)).toBe('Tea x3 One');
    expect(fillIn({ n: '{{trigger.amount}}', list: ['{{search.data.results}}'] }, context)).toEqual({ n: 3, list: [[{ title: 'One' }]] });
  });
  it('gives an empty text for unknown values and never reads built-in properties', () => {
    for (const path of ['trigger.nothing', 'nobody.text', 'trigger.constructor', 'trigger.__proto__.x', 'constructor.name']) {
      expect(fillText(`[{{${path}}}]`, context)).toBe('[]');
    }
  });
  it('does not fill in placeholders that come from a value', () => {
    expect(fillText('{{trigger.topic}}', { trigger: { topic: '{{secret.text}}' }, secret: { text: 'x' } })).toBe('{{secret.text}}');
  });
});

it('compares numbers as numbers and texts without regard to case', () => {
  expect(checkRule('10', 'greater', '9')).toBe(true);
  expect(checkRule('1.0', 'equals', '1')).toBe(true);
  expect(checkRule(' Yes', 'equals', 'yes')).toBe(true);
  expect(checkRule('abc', 'greater', '1')).toBe(false);
  expect(checkRule('[]', 'empty', '')).toBe(true);
});

describe('checks before publishing', () => {
  it('accepts a complete workflow', () => expect(messages(simple())).toEqual([]));
  it('finds circles, loose steps, missing settings and wrong placeholders', () => {
    const circle = simple();
    circle.edges.push(edge('write', 'write'));
    expect(messages(circle)).toContain('write: The connections form a circle.');
    expect(makesCircle(simple(), 'end_1', 'trigger')).toBe(true);
    expect(makesCircle(simple(), 'trigger', 'end_1')).toBe(false);

    const loose = simple();
    loose.nodes.push(llm('alone', ''), llm('late', '{{end_1.text}} {{nobody.text}}'));
    loose.edges.push(edge('trigger', 'late'), edge('late', 'end_1'));
    expect(messages(loose)).toEqual([
      'alone: Write a prompt.',
      'alone: No connection leads to this step.',
      'alone: Connect this step to a next step.',
      'late: The placeholder {{end_1}} names a step that does not run before this one.',
      'late: The placeholder {{nobody}} names a step that does not exist.',
    ]);
    expect(messages({ nodes: [], edges: [] })).toEqual(['null: A workflow needs exactly one trigger.', 'null: Add an end step.']);
  });
  it('wants every exit of a condition connected, and no exit that does not exist', () => {
    const definition = simple();
    const check = newNode('condition', 'check', 'Check');
    check.config.rules.push({ left: '{{write.text}}', operator: 'not_empty', right: '' });
    definition.nodes.push(check);
    definition.edges = [edge('trigger', 'write'), edge('write', 'check'), edge('check', 'end_1', 'true'), edge('write', 'end_1', 'error')];
    expect(messages(definition)).toEqual(['write: A connection uses an exit that this step does not have.', 'check: Connect the exit "false".']);
  });
});

describe('what runs next', () => {
  const definition: WorkflowDefinition = {
    nodes: [newNode('trigger', 'trigger', 'S'), newNode('condition', 'c', 'C'), llm('yes'), llm('no'), llm('after_no'), newNode('merge', 'm', 'M'), newNode('end', 'e', 'E')],
    edges: [edge('trigger', 'c'), edge('c', 'yes', 'true'), edge('c', 'no', 'false'), edge('no', 'after_no'), edge('yes', 'm'), edge('after_no', 'm'), edge('m', 'e')],
  };
  const states = (values: Record<string, [string, string?]>) =>
    definition.nodes.map(({ id }) => ({ nodeId: id, status: (values[id]?.[0] ?? 'pending') as 'pending', branch: values[id]?.[1] ?? null }));

  it('takes one branch, skips the other, and lets a merge ignore skipped branches', () => {
    expect(nextSteps(definition, states({}))).toEqual({ ready: ['trigger'], skip: [] });
    const decided = { trigger: ['completed'], c: ['completed', 'true'] } as Record<string, [string, string?]>;
    expect(nextSteps(definition, states(decided))).toEqual({ ready: ['yes'], skip: ['no'] });
    expect(nextSteps(definition, states({ ...decided, no: ['skipped'], yes: ['running'] }))).toEqual({ ready: [], skip: ['after_no'] });
    expect(nextSteps(definition, states({ ...decided, no: ['skipped'], after_no: ['skipped'], yes: ['completed'] })).ready).toEqual(['m']);
  });
  it('starts a merge with the first result when it should not wait', () => {
    const first = structuredClone(definition);
    first.nodes = first.nodes.map((node) => (node.type === 'merge' ? { ...node, config: { wait: 'any' } } : node));
    const both = { trigger: ['completed'], c: ['completed', 'true'], yes: ['completed'], no: ['completed'], after_no: ['running'] } as Record<string, [string, string?]>;
    expect(nextSteps(first, states(both)).ready).toEqual(['m']);
    expect(nextSteps(definition, states(both)).ready).toEqual([]);
  });
});

it('checks the values that start a run', () => {
  const definition = simple();
  const trigger = definition.nodes[0]!;
  if (trigger.type !== 'trigger') throw new Error();
  trigger.config.fields = [
    { name: 'topic', label: 'Topic', type: 'text', required: true },
    { name: 'count', label: 'Count', type: 'number', required: false },
    { name: 'urgent', label: 'Urgent', type: 'boolean', required: true },
  ];
  expect(readWorkflowInput(definition, { topic: 'Tea', count: '3', extra: 'x' })).toEqual({ input: { topic: 'Tea', count: 3, urgent: false } });
  expect(readWorkflowInput(definition, { count: 'many' })).toEqual({ problems: ['Enter "Topic".', '"Count" has the wrong kind of value.'] });
});

it('reads schedules in their own time zone and refuses very frequent ones', () => {
  expect(nextScheduleTime('0 9 * * *', 'Europe/Berlin', new Date('2027-01-01T10:00:00Z')).toISOString()).toBe('2027-01-02T08:00:00.000Z');
  expect(nextScheduleTime('0 9 * * *', 'Europe/Berlin', new Date('2027-07-01T10:00:00Z')).toISOString()).toBe('2027-07-02T07:00:00.000Z');
  expect(scheduleProblem('0 9 * * 1-5', 'UTC')).toBeNull();
  expect(scheduleProblem('*/2 * * * *', 'UTC')).toContain('5 minutes');
  expect(scheduleProblem('0 0 9 * * *', 'UTC')).toContain('five parts');
  expect(scheduleProblem('0 99 * * *', 'UTC')).toContain('cannot be read');
  expect(scheduleProblem('0 9 * * *', 'Mars/Base')).toContain('cannot be read');
});

it('ships one template per category, and each can be published once its settings are complete', () => {
  expect(new Set(WORKFLOW_TEMPLATES.map(({ category }) => category))).toEqual(new Set(TEMPLATE_CATEGORIES));
  for (const template of WORKFLOW_TEMPLATES) {
    expect(workflowDefinitionSchema.parse(template.definition)).toEqual(template.definition);
    const open = workflowProblems(template.definition).filter(({ message }) => !message.startsWith('A schedule needs a value for'));
    expect({ id: template.id, open }).toEqual({ id: template.id, open: [] });
    for (const node of template.definition.nodes) {
      if (node.type !== 'tool') continue;
      expect(defaultToolRegistry.get(node.config.tool)!.inputValidator.safeParse(fillIn(node.config.input, { trigger: { question: 'Why tea?', topic: 'Tea', topics: 'Tea', company: 'Acme' } })).error).toBeUndefined();
    }
  }
});
