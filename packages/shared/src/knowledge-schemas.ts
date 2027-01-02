import { z } from 'zod';

export const MEMORY_SCOPES = ['user', 'project', 'workspace', 'agent'] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];
export const MEMORY_MAX_CHARS = 500;
/** Per person, project, workspace or agent. Keeps people choosing what is worth remembering. */
export const MEMORY_MAX_PER_SCOPE = 100;

const memoryContent = z.string().trim().min(3).max(MEMORY_MAX_CHARS);
const expiresAt = z.string().datetime().nullable().optional();
const id = z.string().min(1).max(64);

export const createMemorySchema = z
  .object({ scope: z.enum(MEMORY_SCOPES), content: memoryContent, projectId: id.optional(), agentId: id.optional(), expiresAt })
  .superRefine((value, context) => {
    if (value.scope === 'project' && !value.projectId) context.addIssue({ code: 'custom', path: ['projectId'], message: 'Choose a project' });
    if (value.scope === 'agent' && !value.agentId) context.addIssue({ code: 'custom', path: ['agentId'], message: 'Choose an agent' });
  });
export const updateMemorySchema = z
  .object({ content: memoryContent.optional(), expiresAt, accept: z.literal(true).optional() })
  .refine((value) => Object.values(value).some((item) => item !== undefined), 'Nothing to change');

const tags = z.array(z.string().trim().toLowerCase().min(1).max(40)).max(10);

export const addDocumentSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    projectId: id.nullable().optional(),
    tags: tags.default([]),
    /** Exactly one of these. */
    text: z.string().max(5_000_000).optional(),
    url: z.string().trim().url().max(2000).regex(/^https?:\/\//i, 'Use a web address').optional(),
    file: z.object({ mimeType: z.string().max(200), base64: z.string().max(12_000_000) }).optional(),
  })
  .refine((value) => [value.text, value.url, value.file].filter((item) => item !== undefined).length === 1, 'Give a text, an address or a file')
  .refine((value) => value.url !== undefined || value.name, { path: ['name'], message: 'Enter a name' });
export const updateDocumentSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  tags: tags.optional(),
  projectId: id.nullable().optional(),
});

export const searchKnowledgeSchema = z.object({
  query: z.string().trim().min(2).max(500),
  projectId: id.optional(),
  tags: tags.optional(),
  documentId: id.optional(),
  limit: z.number().int().min(1).max(10).optional(),
});

export interface KnowledgeHit {
  documentId: string;
  document: string;
  /** Where the document came from, when it was added from the web. */
  url: string | null;
  heading: string | null;
  page: number | null;
  text: string;
  /** How the passage was found. */
  foundBy: Array<'meaning' | 'words'>;
}
