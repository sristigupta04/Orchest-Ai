'use client';

import { useId, useRef, type ReactNode } from 'react';
import {
  branchesOf,
  CONDITION_OPERATORS,
  CONNECTABLE_PROVIDERS,
  INPUT_FIELD_TYPES,
  isWorkStep,
  makesCircle,
  PROVIDER_CATALOG,
  stepsBefore,
  type ConditionOperator,
  type WorkflowBranch,
  type WorkflowDefinition,
  type WorkflowInputField,
  type WorkflowNode,
  type WorkflowNodeOf,
} from '@orchestai/shared/client';
import { api } from '@/lib/api';
import type { AgentProfileDto, AiConnectionDto, ApiKeyDto, ToolInfoDto } from '@/lib/types';
import { ModelInput } from '../ModelChoices';
import { Button, cx, Field, Input, Select, Textarea } from '../ui';
import { branchLabel, connect, replaceStep, STEP_INFO, valuesOf } from './steps';

export interface EditorData {
  agents: AgentProfileDto[];
  tools: ToolInfoDto[];
  keys: ApiKeyDto[];
  connections: AiConnectionDto[];
}
type Choice = { label: string; value: string };

/** For people who cannot drag. */
const MOVES = [
  ['left', '←', -40, 0],
  ['right', '→', 40, 0],
  ['up', '↑', 0, -40],
  ['down', '↓', 0, 40],
] as const;

/** A text field with a menu that puts the value of an earlier step at the cursor. */
function ValueField({ label, value, onChange, values, hint, rows = 1, mono }: { label: string; value: string; onChange: (value: string) => void; values: Choice[]; hint?: string; rows?: number; mono?: boolean }) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const insert = (text: string) => {
    const { selectionStart: start = value.length, selectionEnd: end = value.length } = ref.current ?? {};
    onChange(value.slice(0, start) + text + value.slice(end));
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(start + text.length, start + text.length);
    });
  };
  return (
    <div>
      <Field label={label} htmlFor={id} hint={hint}>
        <Textarea id={id} ref={ref} rows={rows} value={value} onChange={(event) => onChange(event.target.value)} className={cx('!min-h-0', mono && 'font-mono text-xs')} />
      </Field>
      {values.length > 0 && (
        <Select acts aria-label={`Insert a value into ${label}`} value="" onChange={(event) => insert(event.target.value)} className="mt-1 !py-1 text-xs">
          <option value="">Insert a value…</option>
          {values.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}

function Choose({ label, value, onChange, options, hint }: { label: string; value: string; onChange: (value: string) => void; options: Array<[string, string]>; hint?: string }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function Text({ label, value, onChange, hint, type = 'text', ...rest }: { label: string; value: string | number; onChange: (value: string) => void; hint?: string; type?: string; min?: number; max?: number; maxLength?: number; placeholder?: string }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Input id={id} type={type} value={value} onChange={(event) => onChange(event.target.value)} {...rest} />
    </Field>
  );
}

const fieldName = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 40);
const TYPE_LABELS: Record<WorkflowInputField['type'], string> = { text: 'Short text', long_text: 'Long text', number: 'Number', boolean: 'Yes or no' };
const SCHEDULES: Array<[string, string]> = [
  ['0 * * * *', 'Every hour'],
  ['0 8 * * *', 'Every day at 8:00'],
  ['0 8 * * 1-5', 'Monday to Friday at 8:00'],
  ['0 8 * * 1', 'Every Monday at 8:00'],
  ['0 8 1 * *', 'On the first day of the month at 8:00'],
];

function TriggerSettings({ node, isUsed, onChange }: { node: WorkflowNodeOf<'trigger'>; /** Does a text already contain this field? */ isUsed: (name: string) => boolean; onChange: (config: Partial<WorkflowNodeOf<'trigger'>['config']>) => void }) {
  const { kind, fields, cron, timezone, defaults } = node.config;
  const known = SCHEDULES.some(([value]) => value === cron);
  const setField = (index: number, change: Partial<WorkflowInputField>) => onChange({ fields: fields.map((field, position) => (position === index ? { ...field, ...change } : field)) });
  return (
    <>
      <Choose
        label="Starts"
        value={kind}
        onChange={(value) => onChange({ kind: value as typeof kind, ...(value === 'schedule' && !cron ? { cron: '0 8 * * 1-5', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}) })}
        options={[['manual', 'By hand'], ['schedule', 'On a schedule'], ['webhook', 'By webhook']]}
        hint={kind === 'manual' ? undefined : 'Publish the workflow, then turn it on.'}
      />
      {kind === 'schedule' && (
        <>
          <Choose label="Time" value={known ? cron : 'own'} onChange={(value) => onChange({ cron: value === 'own' ? '30 9 * * 2' : value })} options={[...SCHEDULES, ['own', 'Own schedule']]} />
          {!known && <Text label="Schedule" value={cron} onChange={(value) => onChange({ cron: value })} hint="Minute, hour, day, month, weekday. 30 9 * * 2 is every Tuesday at 9:30." />}
          <Text label="Time zone" value={timezone} onChange={(value) => onChange({ timezone: value })} hint="For example Europe/Berlin" />
        </>
      )}
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-slate-700">Input fields</legend>
        {fields.length === 0 && <p className="text-xs text-slate-600">None. The workflow starts without questions.</p>}
        {fields.map((field, index) => (
          <div key={index} className="space-y-2 rounded-lg border border-slate-200 p-3">
            <Text
              label={`Field ${index + 1}`}
              value={field.label}
              maxLength={80}
              onChange={(label) => {
                // The name in placeholders follows the label until a text uses it.
                const automatic = field.name === `field_${index + 1}` || field.name === fieldName(field.label);
                setField(index, automatic && !isUsed(field.name) ? { label, name: fieldName(label) || `field_${index + 1}` } : { label });
              }}
            />
            <p className="text-xs text-slate-600">
              In texts: <code>{`{{trigger.${field.name}}}`}</code>
            </p>
            <Choose label="Kind" value={field.type} onChange={(type) => setField(index, { type: type as WorkflowInputField['type'] })} options={INPUT_FIELD_TYPES.map((type) => [type, TYPE_LABELS[type]])} />
            {kind === 'schedule' && (
              <Text label="Value for scheduled runs" value={String(defaults[field.name] ?? '')} onChange={(value) => onChange({ defaults: { ...defaults, [field.name]: value } })} />
            )}
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={field.required} onChange={(event) => setField(index, { required: event.target.checked })} className="h-4 w-4" />
                Required
              </label>
              <Button variant="ghost" size="sm" onClick={() => onChange({ fields: fields.filter((_, position) => position !== index) })}>
                Remove
              </Button>
            </div>
          </div>
        ))}
        {fields.length < 20 && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              let number = fields.length + 1;
              while (fields.some(({ name }) => name === `field_${number}`)) number += 1;
              onChange({ fields: [...fields, { name: `field_${number}`, label: `Field ${number}`, type: 'text', required: true }] });
            }}
          >
            Add field
          </Button>
        )}
      </fieldset>
    </>
  );
}

interface JsonSchema {
  type?: string | string[];
  enum?: unknown[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
}

/** Fields for the input of a tool. Lists and objects are written as JSON. */
function ToolInput({ tool, input, onChange, values }: { tool: ToolInfoDto; input: Record<string, unknown>; onChange: (input: Record<string, unknown>) => void; values: Choice[] }) {
  const { properties = {}, required = [] } = tool.inputSchema as JsonSchema;
  const set = (key: string, value: unknown) => {
    const next = { ...input, [key]: value };
    if (value === '' || value === undefined) delete next[key];
    onChange(next);
  };
  return (
    <>
      {Object.entries(properties).map(([key, schema]) => {
        const label = `${key}${required.includes(key) ? '' : ' (optional)'}`;
        const value = input[key];
        const options = schema.enum ?? (schema.type === 'boolean' ? [true, false] : null);
        if (options) {
          return <Choose key={key} label={label} hint={schema.description} value={value === undefined ? '' : String(value)} onChange={(text) => set(key, options.find((option) => String(option) === text))} options={[['', 'Not set'], ...options.map((option): [string, string] => [String(option), String(option)])]} />;
        }
        const isText = schema.type === 'string' || schema.type === undefined;
        return (
          <ValueField
            key={key}
            label={label}
            hint={`${schema.description ?? ''}${isText || schema.type === 'integer' || schema.type === 'number' ? '' : ' Write JSON.'}`.trim() || undefined}
            value={typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value)}
            values={values}
            rows={isText ? 2 : 1}
            onChange={(text) => {
              if (isText || !text.trim()) return set(key, text);
              try {
                set(key, JSON.parse(text));
              } catch {
                // Still being written, or a placeholder.
                set(key, text);
              }
            }}
          />
        );
      })}
    </>
  );
}

const OPERATOR_LABELS: Record<ConditionOperator, string> = {
  equals: 'is',
  not_equals: 'is not',
  contains: 'contains',
  not_contains: 'does not contain',
  greater: 'is greater than',
  less: 'is less than',
  empty: 'is empty',
  not_empty: 'is not empty',
};

/** All settings of one step. Everything the canvas can do is also possible here with the keyboard. */
export function StepSettings({ definition, node, data, problems, readOnly, onChange, onRemove }: { definition: WorkflowDefinition; node: WorkflowNode; data: EditorData; problems: string[]; readOnly: boolean; onChange: (definition: WorkflowDefinition, options?: { moving?: boolean }) => void; onRemove: () => void }) {
  const before = stepsBefore(definition, node.id);
  const values = definition.nodes.filter(({ id }) => before.has(id)).flatMap(valuesOf);
  const update = (change: Partial<WorkflowNode>) => onChange(replaceStep(definition, { ...node, ...change } as WorkflowNode));
  const set = (config: object) => update({ config: { ...node.config, ...config } } as Partial<WorkflowNode>);
  const agents: Array<[string, string]> = data.agents.filter(({ enabled }) => enabled).map(({ id, name }) => [id, name]);
  const canFail = isWorkStep(node.type) && node.type !== 'approval';

  let fields: ReactNode;
  switch (node.type) {
    case 'trigger':
      fields = <TriggerSettings node={node} isUsed={(name) => JSON.stringify(definition.nodes).includes(`{{trigger.${name}}}`)} onChange={set} />;
      break;
    case 'llm': {
      const { provider, model, system, prompt, format, fields: names } = node.config;
      fields = (
        <>
          <ValueField label="Prompt" value={prompt} onChange={(value) => set({ prompt: value })} values={values} rows={8} />
          <Choose label="Answer" value={format} onChange={(value) => set({ format: value })} options={[['text', 'Text'], ['json', 'Named fields']]} hint="Named fields can be used one by one in later steps and conditions." />
          {format === 'json' && (
            <NameList label="Field names" names={names} onChange={(list) => set({ fields: list })} />
          )}
          <Choose
            label="Model"
            value={provider}
            onChange={(value) => set({ provider: value, model: '' })}
            options={[['auto', 'Model route of the workspace'], ...CONNECTABLE_PROVIDERS.map((name): [string, string] => [name, PROVIDER_CATALOG[name].label])]}
          />
          {provider !== 'auto' && <ModelInput id="step-model" label="Model name" provider={provider} value={model} onChange={(value) => set({ model: value })} connections={data.connections} />}
          <ValueField label="Role of the model (optional)" value={system} onChange={(value) => set({ system: value })} values={[]} rows={2} />
        </>
      );
      break;
    }
    case 'agent':
      fields = (
        <>
          <Choose label="Agent" value={node.config.agentId} onChange={(agentId) => set({ agentId })} options={[['', 'Choose an agent'], ...agents]} />
          <ValueField label="Instructions" value={node.config.instructions} onChange={(instructions) => set({ instructions })} values={values} rows={6} />
        </>
      );
      break;
    case 'planner': {
      const { agentIds } = node.config;
      fields = (
        <>
          <ValueField label="Task of the team" value={node.config.instructions} onChange={(instructions) => set({ instructions })} values={values} rows={6} hint="A person approves the plan before the team starts." />
          <fieldset>
            <legend className="text-sm font-medium text-slate-700">Agents</legend>
            <p className="text-xs text-slate-600">Without a choice, the team can use every agent.</p>
            {agents.map(([id, name]) => (
              <label key={id} className="mt-1.5 flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" className="h-4 w-4" checked={agentIds.includes(id)} onChange={(event) => set({ agentIds: event.target.checked ? [...agentIds, id] : agentIds.filter((other) => other !== id) })} />
                {name}
              </label>
            ))}
          </fieldset>
        </>
      );
      break;
    }
    case 'tool':
    case 'mcp': {
      const tools = data.tools.filter(({ source }) => (source?.kind === 'mcp') === (node.type === 'mcp'));
      const tool = tools.find(({ name }) => name === node.config.tool);
      fields = (
        <>
          <Choose
            label="Tool"
            value={node.config.tool}
            onChange={(name) => set({ tool: name, input: {} })}
            options={[['', tools.length > 0 ? 'Choose a tool' : 'No tool available'], ...tools.map((item): [string, string] => [item.name, item.source ? `${item.name} (${item.source.name})` : item.name])]}
            hint={tool?.description}
          />
          {tool && !tool.configured && <p className="text-xs font-medium text-amber-800">This tool is not set up yet: {tool.missingConfig.join(', ')}</p>}
          {tool?.access === 'write' && <p className="text-xs font-medium text-amber-800">This tool changes things. Each run asks a person before it.</p>}
          {tool && <ToolInput tool={tool} input={node.config.input} onChange={(input) => set({ input })} values={values} />}
        </>
      );
      break;
    }
    case 'api': {
      const { method, url, body, key } = node.config;
      fields = (
        <>
          <Choose label="Method" value={method} onChange={(value) => set({ method: value })} options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((value) => [value, value])} hint={method === 'GET' ? undefined : 'Each run asks a person before it sends this.'} />
          <ValueField label="Address" value={url} onChange={(value) => set({ url: value })} values={values} rows={2} mono />
          {method !== 'GET' && <ValueField label="Body (JSON or text)" value={body} onChange={(value) => set({ body: value })} values={values} rows={6} mono />}
          <Choose label="API key" value={key} onChange={(value) => set({ key: value })} options={[['', 'None'], ...data.keys.map((item): [string, string] => [item.name, `${item.name} (${item.host})`])]} hint="Admins save keys on the Integrations page." />
        </>
      );
      break;
    }
    case 'condition': {
      const { match, rules } = node.config;
      const setRule = (index: number, change: object) => set({ rules: rules.map((rule, position) => (position === index ? { ...rule, ...change } : rule)) });
      fields = (
        <>
          {rules.length > 1 && <Choose label="Yes, when" value={match} onChange={(value) => set({ match: value })} options={[['all', 'all rules are true'], ['any', 'at least one rule is true']]} />}
          {rules.map((rule, index) => (
            <div key={index} className="space-y-2 rounded-lg border border-slate-200 p-3">
              <ValueField label={`Rule ${index + 1}: value`} value={rule.left} onChange={(left) => setRule(index, { left })} values={values} />
              <Choose label="Comparison" value={rule.operator} onChange={(operator) => setRule(index, { operator })} options={CONDITION_OPERATORS.map((operator) => [operator, OPERATOR_LABELS[operator]])} />
              {!rule.operator.endsWith('empty') && <ValueField label="Compared with" value={rule.right} onChange={(right) => setRule(index, { right })} values={values} />}
              <Button variant="ghost" size="sm" onClick={() => set({ rules: rules.filter((_, position) => position !== index) })}>
                Remove rule
              </Button>
            </div>
          ))}
          {rules.length < 10 && (
            <Button variant="secondary" size="sm" onClick={() => set({ rules: [...rules, { left: '', operator: 'equals', right: '' }] })}>
              Add rule
            </Button>
          )}
        </>
      );
      break;
    }
    case 'merge':
      fields = <Choose label="Goes on" value={node.config.wait} onChange={(wait) => set({ wait })} options={[['all', 'when all paths have finished'], ['any', 'with the first finished path']]} hint="Paths that were not taken do not count." />;
      break;
    case 'memory':
      fields = (
        <>
          <Choose label="Action" value={node.config.action} onChange={(action) => set({ action })} options={[['read', 'Read saved notes'], ['suggest', 'Suggest a new note']]} />
          {node.config.action === 'suggest' && <ValueField label="Note" value={node.config.content} onChange={(content) => set({ content })} values={values} rows={3} hint="A person accepts it on the Memory page." />}
        </>
      );
      break;
    case 'document':
      fields = (
        <>
          <ValueField label="Search for" value={node.config.query} onChange={(query) => set({ query })} values={values} rows={2} />
          <Text label="Tags (optional)" value={node.config.tags.join(', ')} onChange={(value) => set({ tags: value.split(',').map((tag) => tag.trimStart().slice(0, 40)).filter((tag, index) => tag || index > 0).slice(0, 10) })} hint="Separate several with commas." />
        </>
      );
      break;
    case 'approval':
      fields = <ValueField label="Question to the person" value={node.config.message} onChange={(message) => set({ message })} values={values} rows={6} hint="If nobody connects the exit “Rejected”, a rejection ends the run." />;
      break;
    case 'delay':
      fields = <Text label="Minutes" type="number" min={0} max={43200} value={node.config.minutes} onChange={(value) => set({ minutes: Math.min(43200, Math.max(0, Number(value) || 0)) })} hint="Up to 30 days (43200 minutes)." />;
      break;
    case 'end':
      fields = (
        <>
          <ValueField label="Result" value={node.config.result} onChange={(result) => set({ result })} values={values} rows={6} hint="Leave it empty to use the results of the steps before." />
          <Choose label="The run counts as" value={node.config.outcome} onChange={(outcome) => set({ outcome })} options={[['completed', 'completed'], ['failed', 'failed']]} />
        </>
      );
      break;
    default:
      fields = <p className="text-sm text-slate-600">Connect this step to every path that should start at the same time.</p>;
  }

  return (
    <fieldset disabled={readOnly} aria-label={`Settings of ${node.name}`} className="space-y-4">
      <p className="text-xs text-slate-600">{STEP_INFO[node.type].hint}</p>
      {problems.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <Text label="Name" value={node.name} maxLength={80} onChange={(name) => update({ name })} />
      {fields}
      {canFail && (
        <div className="space-y-4 border-t border-slate-100 pt-4">
          <div className="grid grid-cols-2 gap-3">
            <Choose label="Tries after a failure" value={String(node.retries)} onChange={(value) => update({ retries: Number(value) })} options={['0', '1', '2', '3', '4'].map((value) => [value, value === '0' ? 'None' : value])} />
            {node.retries > 0 && <Text label="Seconds between" type="number" min={0} max={3600} value={node.retryWaitSeconds} onChange={(value) => update({ retryWaitSeconds: Math.min(3600, Math.max(0, Math.round(Number(value) || 0))) })} />}
          </div>
          <Choose label="When it still fails" value={node.onError} onChange={(onError) => update({ onError: onError as WorkflowNode['onError'] })} options={[['stop', 'Stop the run'], ['continue', 'Go on without a result'], ['branch', 'Use the exit “Failed”']]} />
        </div>
      )}
      {node.type !== 'end' && (
        <div className="space-y-3 border-t border-slate-100 pt-4">
          {branchesOf(node).map((branch) => (
            <NextSteps key={branch ?? 'next'} definition={definition} node={node} branch={branch} onChange={onChange} />
          ))}
        </div>
      )}
      {!readOnly && (
        <fieldset className="border-t border-slate-100 pt-4">
          <legend className="sr-only">Move on the canvas</legend>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-sm font-medium text-slate-700" aria-hidden="true">
              Move on the canvas
            </span>
            {MOVES.map(([name, arrow, x, y]) => (
              <Button
                key={name}
                size="sm"
                variant="secondary"
                aria-label={`Move ${name}`}
                onClick={() => onChange({ ...definition, nodes: definition.nodes.map((step) => (step.id === node.id ? { ...step, position: { x: step.position.x + x, y: step.position.y + y } } : step)) }, { moving: true })}
              >
                {arrow}
              </Button>
            ))}
          </div>
        </fieldset>
      )}
      {node.type !== 'trigger' && !readOnly && (
        <Button variant="danger-outline" size="sm" onClick={onRemove}>
          Delete step
        </Button>
      )}
    </fieldset>
  );
}

function NameList({ label, names, onChange }: { label: string; names: string[]; onChange: (names: string[]) => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-slate-700">{label}</legend>
      {names.map((name, index) => (
        <div key={index} className="flex gap-2">
          <Input
            aria-label={`${label} ${index + 1}`}
            value={name}
            maxLength={40}
            className="font-mono text-xs"
            onChange={(event) => onChange(names.map((other, position) => (position === index ? event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') : other)))}
          />
          <Button variant="ghost" size="sm" aria-label={`Remove ${name}`} onClick={() => onChange(names.filter((_, position) => position !== index))}>
            Remove
          </Button>
        </div>
      ))}
      {names.length < 20 && (
        <Button variant="secondary" size="sm" onClick={() => onChange([...names, `field_${names.length + 1}`])}>
          Add field
        </Button>
      )}
    </fieldset>
  );
}

function NextSteps({ definition, node, branch, onChange }: { definition: WorkflowDefinition; node: WorkflowNode; branch: WorkflowBranch | null; onChange: (definition: WorkflowDefinition) => void }) {
  const id = useId();
  const edges = definition.edges.filter((edge) => edge.source === node.id && edge.branch === branch);
  const open = definition.nodes.filter(({ id: target, type }) => type !== 'trigger' && !edges.some((edge) => edge.target === target) && !makesCircle(definition, node.id, target));
  const title = branch === null && node.type !== 'approval' ? 'Next step' : `Next step after “${branchLabel(branch, node.type)}”`;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {title}
      </label>
      {edges.length > 0 && (
        <ul className="mt-1 space-y-1">
          {edges.map((edge) => {
            const name = definition.nodes.find(({ id: target }) => target === edge.target)?.name ?? edge.target;
            return (
              <li key={edge.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1 text-sm text-slate-800">
                <span className="min-w-0 truncate">{name}</span>
                <Button variant="ghost" size="sm" aria-label={`Remove connection to ${name}`} onClick={() => onChange({ ...definition, edges: definition.edges.filter((other) => other !== edge) })}>
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <Select acts id={id} value="" className="mt-1" onChange={(event) => onChange(connect(definition, node.id, branch, event.target.value))} disabled={open.length === 0}>
        <option value="">{open.length === 0 ? 'No other step fits' : 'Connect to…'}</option>
        {open.map((target) => (
          <option key={target.id} value={target.id}>
            {target.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

export async function loadEditorData(): Promise<EditorData> {
  const [{ agents }, { tools }, { apiKeys }, { connections }] = await Promise.all([
    api<{ agents: AgentProfileDto[] }>('/agents'),
    api<{ tools: ToolInfoDto[] }>('/tools'),
    api<{ apiKeys: ApiKeyDto[] }>('/api-keys'),
    api<{ connections: AiConnectionDto[] }>('/ai-connections').catch(() => ({ connections: [] })),
  ]);
  return { agents, tools, keys: apiKeys, connections };
}
