import { z } from 'zod';
import { callJson, type PluginContext, type PluginManifest } from './types.js';

const notion = <T>(context: PluginContext, path: string, method = 'GET', body?: unknown) =>
  callJson<T>(context, 'Notion', `https://api.notion.com/v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${context.config.token}`, 'notion-version': '2022-06-28' },
    body,
  });

type RichText = Array<{ plain_text?: string }>;
interface NotionPage {
  id: string;
  url: string;
  last_edited_time?: string;
  properties?: Record<string, { type?: string; title?: RichText }>;
}
const plain = (text?: RichText) => (text ?? []).map((part) => part.plain_text ?? '').join('');
const titleOf = (page: NotionPage) => plain(Object.values(page.properties ?? {}).find((property) => property.type === 'title')?.title) || 'Untitled';

const idSchema = z.string().trim().regex(/^[0-9a-f-]{32,36}$/i, 'Use the page ID from a search');

export const notionPlugin: PluginManifest = {
  id: 'notion',
  name: 'Notion',
  version: '1.0.0',
  description: 'Search and read pages, and create new ones.',
  category: 'documents',
  website: 'https://www.notion.so/my-integrations',
  setup: [
    'Create an internal integration at notion.so/my-integrations and copy its secret.',
    'In Notion, open each page the agents may use, choose Connections, and add the integration. Other pages stay hidden.',
  ],
  fields: [{ key: 'token', label: 'Integration secret', secret: true, validator: z.string().trim().regex(/^(ntn_|secret_)\S{10,200}$/, 'The secret starts with ntn_ or secret_') }],
  tools: [
    {
      name: 'notion_search',
      version: '1',
      access: 'read',
      description: 'Search the Notion pages shared with OrchestAI by title.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      inputValidator: z.object({ query: z.string().trim().max(200) }).strict(),
      outputValidator: z.object({ pages: z.array(z.object({ id: z.string(), title: z.string(), url: z.string(), lastEdited: z.string() })) }),
      permissions: ['notion:read'],
      async run(input: { query: string }, context) {
        const { results } = await notion<{ results: NotionPage[] }>(context, 'search', 'POST', {
          query: input.query,
          page_size: 20,
          filter: { property: 'object', value: 'page' },
        });
        return {
          output: { pages: results.map((page) => ({ id: page.id, title: titleOf(page), url: page.url, lastEdited: page.last_edited_time ?? '' })) },
          summary: `Found ${results.length} Notion pages.`,
        };
      },
    },
    {
      name: 'notion_read_page',
      version: '1',
      access: 'read',
      description: 'Read the text of a Notion page. Returns up to 100 blocks.',
      inputSchema: { type: 'object', properties: { pageId: { type: 'string' } }, required: ['pageId'], additionalProperties: false },
      inputValidator: z.object({ pageId: idSchema }).strict(),
      outputValidator: z.object({ title: z.string(), url: z.string(), text: z.string(), complete: z.boolean() }),
      permissions: ['notion:read'],
      async run(input: { pageId: string }, context) {
        type Block = { type: string } & Record<string, { rich_text?: RichText }>;
        const [page, blocks] = await Promise.all([
          notion<NotionPage>(context, `pages/${input.pageId}`),
          notion<{ results: Block[]; has_more: boolean }>(context, `blocks/${input.pageId}/children?page_size=100`),
        ]);
        const text = blocks.results.map((block) => plain(block[block.type]?.rich_text)).filter(Boolean).join('\n');
        return { output: { title: titleOf(page), url: page.url, text, complete: !blocks.has_more }, summary: `Read the Notion page "${titleOf(page)}".` };
      },
    },
    {
      name: 'notion_create_page',
      version: '1',
      access: 'write',
      description: 'Create a page below an existing Notion page. Always needs approval.',
      inputSchema: {
        type: 'object',
        properties: { parentPageId: { type: 'string' }, title: { type: 'string' }, text: { type: 'string', description: 'Plain text. Each line becomes a paragraph.' } },
        required: ['parentPageId', 'title', 'text'],
        additionalProperties: false,
      },
      inputValidator: z
        .object({ parentPageId: idSchema, title: z.string().trim().min(1).max(200), text: z.string().max(50000) })
        .strict()
        .refine(({ text }) => paragraphs(text).length <= 100, 'Notion accepts up to 100 paragraphs at once'),
      outputValidator: z.object({ id: z.string(), url: z.string() }),
      permissions: ['notion:write'],
      async run(input: { parentPageId: string; title: string; text: string }, context) {
        const { id, url } = await notion<NotionPage>(context, 'pages', 'POST', {
          parent: { page_id: input.parentPageId },
          properties: { title: { title: [{ text: { content: input.title } }] } },
          children: paragraphs(input.text).map((content) => ({ type: 'paragraph', paragraph: { rich_text: [{ text: { content } }] } })),
        });
        return { output: { id, url }, summary: `Created the Notion page "${input.title}".` };
      },
    },
  ],
  async check(context) {
    const me = await notion<{ name?: string; bot?: { workspace_name?: string } }>(context, 'users/me');
    return [me.name, me.bot?.workspace_name].filter(Boolean).join(' in ') || 'Notion integration';
  },
};

/** Notion accepts up to 2,000 characters per piece of text. */
function paragraphs(text: string): string[] {
  return text.split(/\n+/).filter((line) => line.trim()).flatMap((line) => line.match(/.{1,2000}/gs) ?? []);
}
