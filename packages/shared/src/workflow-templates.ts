import {
  newNode,
  type WorkflowBranch,
  type WorkflowConfig,
  type WorkflowDefinition,
  type WorkflowInputField,
  type WorkflowNode,
  type WorkflowStepType,
} from './workflow.js';

/** Starting points that people copy and change. They use only built-in tools and the model route of the workspace. */

export const TEMPLATE_CATEGORIES = [
  'Software development',
  'Repository review',
  'Research',
  'Document generation',
  'Business operations',
  'Marketing',
  'Data analysis',
  'Content production',
  'Customer support',
  'Project management',
  'Personal productivity',
  'Media',
] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

export interface WorkflowTemplate {
  id: string;
  category: TemplateCategory;
  name: string;
  description: string;
  /** What has to be set up before the first run. */
  needs: string[];
  definition: WorkflowDefinition;
}

type Settings<T extends WorkflowStepType> = Partial<WorkflowConfig<T>>;
type Step = WorkflowNode & { column: number };

const step = <T extends WorkflowStepType>(column: number, type: T, id: string, name: string, config: Settings<T>, more: Partial<WorkflowNode> = {}): Step => {
  const node = newNode(type, id, name);
  return { ...node, ...more, config: { ...node.config, ...config }, column } as Step;
};
const field = (name: string, label: string, type: WorkflowInputField['type'] = 'text', required = true): WorkflowInputField => ({ name, label, type, required });
const start = (...fields: WorkflowInputField[]) => step(0, 'trigger', 'trigger', 'Start', { fields });
const end = (column: number, result: string, id = 'end', name = 'Result') => step(column, 'end', id, name, { result });
const ask = (column: number, id: string, name: string, prompt: string) => step(column, 'llm', id, name, { prompt }, { retries: 1 });
const json = (column: number, id: string, name: string, prompt: string, fields: string[]) => step(column, 'llm', id, name, { prompt, format: 'json', fields }, { retries: 1 });
const search = (column: number, id: string, name: string, query: string, more: Record<string, unknown> = {}) =>
  step(column, 'tool', id, name, { tool: 'web_search', input: { query, maxResults: 6, ...more } }, { retries: 1 });

/** Connections are written as "a > b" or "a:true > b". Steps of one column are drawn below each other. */
function draw(steps: Step[], connections: string[]): WorkflowDefinition {
  const columns = new Map<number, number>();
  const tallest = Math.max(...steps.map(({ column }) => steps.filter((other) => other.column === column).length));
  return {
    nodes: steps.map(({ column, ...node }) => {
      const row = columns.get(column) ?? 0;
      columns.set(column, row + 1);
      const count = steps.filter((other) => other.column === column).length;
      return { ...node, position: { x: column * 290, y: (row + (tallest - count) / 2) * 140 } } as WorkflowNode;
    }),
    edges: connections.map((connection) => {
      const [from, target] = connection.split(' > ') as [string, string];
      const [source, branch = null] = from.split(':') as [string, WorkflowBranch?];
      return { id: connection, source, target, branch };
    }),
  };
}

const SOURCES = 'Use only facts from the sources below. Name the source address after each fact. Say what the sources do not answer.';
const WEB = 'Web search (TAVILY_API_KEY)';
const GITHUB = 'A connected GitHub repository';
const KNOWLEDGE = 'Documents on the Knowledge page';

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'feature-plan',
    category: 'Software development',
    name: 'Feature plan with review',
    description: 'Turns a feature request into a technical plan and test cases. A person checks the plan before the test cases are written.',
    needs: [],
    definition: draw(
      [
        start(field('feature', 'Feature request', 'long_text'), field('stack', 'Languages and frameworks', 'text', false)),
        ask(1, 'plan', 'Write plan', 'Write a technical plan for this feature. Technology: {{trigger.stack}}\n\nRequest: {{trigger.feature}}\n\nList the parts to change, the data changes, the risks and the open questions. Keep it under 500 words.'),
        step(2, 'approval', 'check', 'Check plan', { message: 'Is this plan good enough to write test cases from it?\n\n{{plan.text}}' }),
        ask(3, 'tests', 'Write test cases', 'Write test cases for this plan, with steps and expected results. Include cases that should fail.\n\n{{plan.text}}\n\nNote of the reviewer: {{check.text}}'),
        end(4, '# Plan\n\n{{plan.text}}\n\n# Test cases\n\n{{tests.text}}'),
      ],
      ['trigger > plan', 'plan > check', 'check > tests', 'tests > end'],
    ),
  },
  {
    id: 'repository-review',
    category: 'Repository review',
    name: 'Repository review',
    description: 'Reads the file list and the README of the connected repository and writes a review with the next things to do.',
    needs: [GITHUB],
    definition: draw(
      [
        start(field('focus', 'What to look at', 'text', false)),
        step(1, 'tool', 'files', 'List files', { tool: 'github_list_files', input: {} }, { retries: 1 }),
        step(1, 'tool', 'readme', 'Read README', { tool: 'github_read_file', input: { path: 'README.md' } }, { retries: 1, onError: 'continue' }),
        step(2, 'merge', 'both', 'Collect', {}),
        ask(3, 'review', 'Write review', 'Review this repository. Look at: {{trigger.focus}}\n\nFiles and README:\n{{both.text}}\n\nWrite about structure, documentation, tests and risks. Name the files you mean. You see only the file list and the README, so say where you would have to read the code. End with the five most useful next steps.'),
        end(4, '{{review.text}}'),
      ],
      ['trigger > files', 'trigger > readme', 'files > both', 'readme > both', 'both > review', 'review > end'],
    ),
  },
  {
    id: 'research-brief',
    category: 'Research',
    name: 'Research brief with sources',
    description: 'Searches the web and recent news at the same time and writes a brief that names its sources.',
    needs: [WEB],
    definition: draw(
      [
        start(field('question', 'Question')),
        search(1, 'web', 'Search the web', '{{trigger.question}}'),
        search(1, 'news', 'Search news', '{{trigger.question}}', { topic: 'news', timeRange: 'month' }),
        step(2, 'merge', 'sources', 'Collect sources', {}),
        ask(3, 'brief', 'Write brief', `Answer this question: {{trigger.question}}\n\n${SOURCES} Start with the answer in two sentences.\n\n{{sources.text}}`),
        end(4, '{{brief.text}}'),
      ],
      ['trigger > web', 'trigger > news', 'web > sources', 'news > sources', 'sources > brief', 'brief > end'],
    ),
  },
  {
    id: 'proposal',
    category: 'Document generation',
    name: 'Proposal from your documents',
    description: 'Finds fitting passages in your stored documents and writes a proposal for a customer.',
    needs: [KNOWLEDGE],
    definition: draw(
      [
        start(field('customer', 'Customer'), field('need', 'What the customer needs', 'long_text')),
        step(1, 'document', 'facts', 'Find own documents', { query: '{{trigger.need}}' }, { onError: 'continue' }),
        ask(2, 'draft', 'Write proposal', 'Write a proposal for {{trigger.customer}}.\nNeed: {{trigger.need}}\n\nFacts about us:\n{{facts.text}}\n\nSections: summary, scope, timeline, next step. Do not invent prices, dates or references. Write [to be filled in] where a fact is missing.'),
        step(3, 'approval', 'check', 'Check proposal', { message: 'Can this proposal for {{trigger.customer}} be used?\n\n{{draft.text}}' }),
        end(4, '{{draft.text}}'),
      ],
      ['trigger > facts', 'facts > draft', 'draft > check', 'check > end'],
    ),
  },
  {
    id: 'invoice-check',
    category: 'Business operations',
    name: 'Invoice check',
    description: 'Reads the text of an invoice. Amounts above your limit go to a person, smaller ones pass.',
    needs: [],
    definition: draw(
      [
        start(field('invoice', 'Text of the invoice', 'long_text'), field('limit', 'Limit without approval', 'number')),
        json(1, 'data', 'Read invoice', 'Read this invoice. "total" is the amount to pay as a number without currency. Use null for what is missing.\n\n{{trigger.invoice}}', ['supplier', 'number', 'due_date', 'total', 'currency']),
        step(2, 'condition', 'high', 'Above limit?', { match: 'any', rules: [{ left: '{{data.data.total}}', operator: 'greater', right: '{{trigger.limit}}' }, { left: '{{data.data.total}}', operator: 'empty', right: '' }] }),
        step(3, 'approval', 'ask', 'Ask a person', { message: 'Pay {{data.data.total}} {{data.data.currency}} to {{data.data.supplier}}? Invoice {{data.data.number}}, due {{data.data.due_date}}.' }),
        end(3, 'Below the limit: {{data.data.supplier}}, {{data.data.total}} {{data.data.currency}}, due {{data.data.due_date}}.', 'small', 'Passed'),
        end(4, 'Approved: {{data.data.supplier}}, {{data.data.total}} {{data.data.currency}}, due {{data.data.due_date}}.', 'approved', 'Approved'),
        end(4, 'Rejected: {{data.data.supplier}}, invoice {{data.data.number}}.', 'rejected', 'Rejected'),
      ],
      ['trigger > data', 'data > high', 'high:true > ask', 'high:false > small', 'ask > approved', 'ask:rejected > rejected'],
    ),
  },
  {
    id: 'competitor-news',
    category: 'Marketing',
    name: 'Weekly competitor news',
    description: 'Runs every Monday at 8:00, searches news about a competitor and lists what changed.',
    needs: [WEB],
    definition: draw(
      [
        step(0, 'trigger', 'trigger', 'Every Monday', { kind: 'schedule', cron: '0 8 * * 1', timezone: 'UTC', fields: [field('company', 'Competitor')], defaults: {} }),
        search(1, 'news', 'Search news', '{{trigger.company}} company news', { topic: 'news', timeRange: 'week' }),
        step(2, 'condition', 'any', 'Anything new?', { rules: [{ left: '{{news.data.results}}', operator: 'not_empty', right: '' }] }),
        ask(3, 'summary', 'Write summary', `List what happened at {{trigger.company}} this week: date, event, and why it could matter to us. ${SOURCES}\n\n{{news.text}}`),
        end(4, '{{summary.text}}'),
        end(3, 'No news about {{trigger.company}} this week.', 'nothing', 'Nothing new'),
      ],
      ['trigger > news', 'news > any', 'any:true > summary', 'any:false > nothing', 'summary > end'],
    ),
  },
  {
    id: 'table-analysis',
    category: 'Data analysis',
    name: 'Table analysis with second look',
    description: 'Analyses a small table and has a second step check each number against the data.',
    needs: [],
    definition: draw(
      [
        start(field('table', 'Table as CSV', 'long_text'), field('question', 'Question')),
        ask(1, 'analysis', 'Analyse', 'Answer the question with this table. Show how you got each number.\n\nQuestion: {{trigger.question}}\n\n{{trigger.table}}'),
        ask(2, 'check', 'Check numbers', 'Check this analysis against the table. Recalculate each number. List the errors, or write "No errors found".\n\nTable:\n{{trigger.table}}\n\nAnalysis:\n{{analysis.text}}'),
        end(3, '{{analysis.text}}\n\n## Check\n\n{{check.text}}'),
      ],
      ['trigger > analysis', 'analysis > check', 'check > end'],
    ),
  },
  {
    id: 'blog-post',
    category: 'Content production',
    name: 'Blog post with sources',
    description: 'Searches for facts, writes a post and lets a person check it. Ideas for the title come at the same time.',
    needs: [WEB],
    definition: draw(
      [
        start(field('topic', 'Topic'), field('audience', 'Readers')),
        search(1, 'facts', 'Find facts', '{{trigger.topic}}'),
        ask(2, 'post', 'Write post', `Write a blog post of about 600 words about {{trigger.topic}} for {{trigger.audience}}. Plain words, short paragraphs. ${SOURCES}\n\n{{facts.text}}`),
        ask(2, 'titles', 'Find titles', 'Suggest five factual titles for a blog post about {{trigger.topic}} for {{trigger.audience}}. One per line.'),
        step(3, 'merge', 'both', 'Collect', {}),
        step(4, 'approval', 'check', 'Check post', { message: 'Is this post ready?\n\n{{post.text}}' }),
        end(5, '{{post.text}}\n\n## Titles\n\n{{titles.text}}'),
      ],
      ['trigger > facts', 'facts > post', 'facts > titles', 'post > both', 'titles > both', 'both > check', 'check > end'],
    ),
  },
  {
    id: 'support-reply',
    category: 'Customer support',
    name: 'Support reply',
    description: 'Sorts a customer message. Urgent ones go to a person first. Answers come from your documents.',
    needs: [KNOWLEDGE],
    definition: draw(
      [
        start(field('message', 'Message of the customer', 'long_text')),
        json(1, 'sort', 'Sort message', 'Sort this customer message. "urgency" is high, normal or low. "topic" is a short search text.\n\n{{trigger.message}}', ['topic', 'urgency', 'language']),
        step(2, 'document', 'facts', 'Find answer', { query: '{{sort.data.topic}}' }, { onError: 'continue' }),
        ask(3, 'reply', 'Write reply', 'Write a reply to this customer in {{sort.data.language}}.\n\nMessage: {{trigger.message}}\n\nOur documents:\n{{facts.text}}\n\nPromise nothing that is not in the documents. If they do not answer the question, say that a colleague will reply.'),
        step(4, 'condition', 'urgent', 'Urgent?', { rules: [{ left: '{{sort.data.urgency}}', operator: 'equals', right: 'high' }] }),
        step(5, 'approval', 'check', 'Ask a person', { message: 'Urgent message. Use this reply?\n\n{{reply.text}}' }),
        end(6, '{{reply.text}}', 'urgent_reply', 'Checked reply'),
        end(5, '{{reply.text}}', 'reply_ready', 'Reply'),
      ],
      ['trigger > sort', 'sort > facts', 'facts > reply', 'reply > urgent', 'urgent:true > check', 'urgent:false > reply_ready', 'check > urgent_reply'],
    ),
  },
  {
    id: 'meeting-notes',
    category: 'Project management',
    name: 'Meeting notes to tasks',
    description: 'Pulls decisions and tasks out of meeting notes at the same time and suggests the main decision as a saved note.',
    needs: [],
    definition: draw(
      [
        start(field('notes', 'Notes', 'long_text')),
        ask(1, 'tasks', 'Find tasks', 'List the tasks in these notes as a table: task, person, date. Leave a cell empty when the notes do not say it.\n\n{{trigger.notes}}'),
        json(1, 'decision', 'Find decisions', 'Read these notes. "main" is the most important decision in one sentence, or an empty text. "all" lists every decision, one per line.\n\n{{trigger.notes}}', ['main', 'all']),
        step(2, 'merge', 'both', 'Collect', {}),
        step(3, 'condition', 'has', 'Was there a decision?', { rules: [{ left: '{{decision.data.main}}', operator: 'not_empty', right: '' }] }),
        step(4, 'memory', 'save', 'Suggest note', { action: 'suggest', content: '{{decision.data.main}}' }, { onError: 'continue' }),
        end(5, '# Decisions\n\n{{decision.data.all}}\n\n# Tasks\n\n{{tasks.text}}'),
        end(4, '# Tasks\n\n{{tasks.text}}', 'only_tasks', 'Only tasks'),
      ],
      ['trigger > tasks', 'trigger > decision', 'tasks > both', 'decision > both', 'both > has', 'has:true > save', 'has:false > only_tasks', 'save > end'],
    ),
  },
  {
    id: 'morning-news',
    category: 'Personal productivity',
    name: 'Morning news',
    description: 'Runs on weekdays at 7:00 and sums up the news of the last day about your topics.',
    needs: [WEB],
    definition: draw(
      [
        step(0, 'trigger', 'trigger', 'Every weekday', { kind: 'schedule', cron: '0 7 * * 1-5', timezone: 'UTC', fields: [field('topics', 'Topics')], defaults: {} }),
        search(1, 'news', 'Search news', '{{trigger.topics}}', { topic: 'news', timeRange: 'day' }),
        step(1, 'memory', 'notes', 'Read saved notes', { action: 'read' }),
        step(2, 'merge', 'both', 'Collect', {}),
        ask(3, 'summary', 'Write summary', `Sum up the news about {{trigger.topics}} in at most six points. Skip what my notes say I do not need. ${SOURCES}\n\n{{both.text}}`),
        end(4, '{{summary.text}}'),
      ],
      ['trigger > news', 'trigger > notes', 'news > both', 'notes > both', 'both > summary', 'summary > end'],
    ),
  },
  {
    id: 'video-script',
    category: 'Media',
    name: 'Video script and shot list',
    description: 'Writes a script with sources, then a shot list and a description. It makes texts only, no video files.',
    needs: [WEB],
    definition: draw(
      [
        start(field('topic', 'Topic'), field('minutes', 'Length in minutes', 'number')),
        search(1, 'facts', 'Find facts', '{{trigger.topic}}'),
        ask(2, 'script', 'Write script', `Write a spoken script for a video of {{trigger.minutes}} minutes about {{trigger.topic}}. Count 140 words per minute. ${SOURCES}\n\n{{facts.text}}`),
        ask(3, 'shots', 'Write shot list', 'Write a shot list for this script as a table: time, picture, text on screen.\n\n{{script.text}}'),
        ask(3, 'about', 'Write description', 'Write a title and a description of under 100 words for this video. List the sources.\n\n{{script.text}}'),
        step(4, 'merge', 'both', 'Collect', {}),
        end(5, '# Script\n\n{{script.text}}\n\n# Shot list\n\n{{shots.text}}\n\n# Title and description\n\n{{about.text}}'),
      ],
      ['trigger > facts', 'facts > script', 'script > shots', 'script > about', 'shots > both', 'about > both', 'both > end'],
    ),
  },
];
