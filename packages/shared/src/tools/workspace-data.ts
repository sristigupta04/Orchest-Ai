import { z } from 'zod';
import { MEMORY_MAX_CHARS, type KnowledgeHit } from '../knowledge-schemas.js';
import { ToolError, type OrchestTool, type ToolExecutionContext } from './types.js';

/** What the worker lets a run read and save in its own workspace. */
export interface WorkspaceData {
  searchKnowledge(input: { query: string; tags?: string[] }): Promise<{ hits: KnowledgeHit[]; byMeaning: boolean }>;
  /** Saves a proposal. A person decides whether it is kept. */
  proposeMemory(input: { content: string; about: 'project' | 'person' }): Promise<'proposed' | 'known'>;
  /** A saved API key. It may only be sent to its host. */
  apiKey(name: string): Promise<{ host: string; header: string; value: string } | null>;
  searchResults(query: string): Promise<Array<{ runId: string; title: string; finishedAt: string; text: string }>>;
}

function data(context: ToolExecutionContext): WorkspaceData {
  if (!context.workspace) throw new ToolError('TOOL_NOT_CONFIGURED', 'This tool works only inside a run.');
  return context.workspace;
}

const common = {
  version: '1',
  owner: 'OrchestAI',
  access: 'read' as const,
  timeoutMs: 30000,
  maxPerHour: 300,
  requiresApproval: false,
  enabled: true,
  requiredEnv: [],
  isConfigured: () => true,
};

const searchInput = z.object({
  query: z.string().trim().min(2).max(500),
  tags: z.array(z.string().trim().toLowerCase().max(40)).max(10).optional().catch(undefined),
});

export const searchKnowledgeTool: OrchestTool = {
  ...common,
  name: 'search_knowledge',
  description:
    'Search the documents that this workspace has stored. Use it before the web when the question is about the company, its products, rules or files. Cite the document name, and the page or heading when there is one.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What you want to know, as a full question or with key words.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Only documents with one of these tags. Leave it out unless the task names tags.' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  inputValidator: searchInput,
  outputValidator: z.object({
    passages: z.array(
      z.object({
        source: z.string(),
        documentId: z.string(),
        url: z.string().nullable(),
        text: z.string(),
      }),
    ),
    note: z.string().optional(),
  }),
  permissions: ['knowledge:read'],
  async execute(input, context) {
    const { hits } = await data(context).searchKnowledge(searchInput.parse(input));
    const passages = hits.map(({ document, heading, page, documentId, url, text }) => ({
      source: [document, page !== null && `page ${page}`, heading].filter(Boolean).join(', '),
      documentId,
      url,
      text,
    }));
    return {
      output: { passages, ...(passages.length ? {} : { note: 'The stored documents say nothing about this. Say so, and do not guess.' }) },
      summary: `Found ${passages.length} passages in ${new Set(hits.map(({ documentId }) => documentId)).size} documents.`,
    };
  },
};

const rememberInput = z.object({
  content: z.string().trim().min(3).max(MEMORY_MAX_CHARS),
  about: z.enum(['project', 'person']).catch('project'),
});

export const rememberTool: OrchestTool = {
  ...common,
  name: 'remember',
  maxPerHour: 30,
  description:
    'Suggest one short fact to keep for later tasks, such as a lasting preference or decision. A person decides whether it is kept. Do not save results, guesses, passwords, or things that only matter for this task.',
  inputSchema: {
    type: 'object',
    properties: {
      content: { type: 'string', maxLength: MEMORY_MAX_CHARS, description: 'The fact in one or two sentences.' },
      about: { type: 'string', enum: ['project', 'person'], description: '"person" for preferences of the person you work for, otherwise "project".' },
    },
    required: ['content', 'about'],
    additionalProperties: false,
  },
  inputValidator: rememberInput,
  outputValidator: z.object({ status: z.enum(['proposed', 'known']) }),
  permissions: ['memory:propose'],
  async execute(input, context) {
    const status = await data(context).proposeMemory(rememberInput.parse(input));
    return { output: { status }, summary: status === 'known' ? 'This note exists already.' : 'Suggested a note. A person has to accept it under Memory.' };
  },
};

const resultsInput = z.object({ query: z.string().trim().min(2).max(300) });

export const searchPastResultsTool: OrchestTool = {
  ...common,
  name: 'search_past_results',
  description: 'Search the results of earlier tasks in the same project. Use it when the task builds on work that was done before.',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Key words of the earlier task or result.' } },
    required: ['query'],
    additionalProperties: false,
  },
  inputValidator: resultsInput,
  outputValidator: z.object({
    results: z.array(z.object({ runId: z.string(), title: z.string(), finishedAt: z.string(), text: z.string() })),
    note: z.string().optional(),
  }),
  permissions: ['runs:read'],
  async execute(input, context) {
    const results = await data(context).searchResults(resultsInput.parse(input).query);
    return {
      output: { results, ...(results.length ? { note: 'These are older answers of AI agents. They can be outdated or wrong.' } : { note: 'No earlier result fits.' }) },
      summary: `Found ${results.length} earlier results.`,
    };
  },
};
