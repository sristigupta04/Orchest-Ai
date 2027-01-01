import { z } from 'zod';

const headerNameSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{1,64}$/, 'A header name has letters, numbers and dashes')
  .refine((name) => !['host', 'content-length', 'connection', 'transfer-encoding'].includes(name.toLowerCase()), 'This header cannot be set');

const authSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('bearer'), token: z.string().trim().min(1).max(4000).regex(/^\S+$/, 'A token has no spaces') }),
  z.object({
    type: z.literal('header'),
    name: headerNameSchema,
    value: z.string().trim().min(1).max(4000).regex(/^[^\r\n]*$/, 'Use one line'),
  }),
  z.object({ type: z.literal('oauth') }),
]);
export type McpAuthInput = z.infer<typeof authSchema>;

/** "https://Docs.Example.com/x" becomes "docs.example.com". */
const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => value.replace(/^[a-z]+:\/\//, '').replace(/^\*\./, '').replace(/[/:?#].*$/, ''))
  .pipe(z.string().max(253).regex(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/, 'Use names such as example.com'));

export const webAccessSchema = z.object({
  allowedDomains: z.array(domainSchema).max(200),
  blockedDomains: z.array(domainSchema).max(200),
});

export const createMcpServerSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(60),
    /** Short name inside tool names. Without separators, so two servers can never produce the same tool name. */
    slug: z.string().trim().regex(/^[a-z][a-z0-9]{1,15}$/, 'Use 2 to 16 small letters and numbers, starting with a letter'),
    scope: z.enum(['workspace', 'personal']).default('workspace'),
    transport: z.enum(['http', 'local']),
    url: z.string().trim().url('Enter a valid URL').max(500).optional(),
    localKey: z.string().max(100).optional(),
    auth: authSchema.default({ type: 'none' }),
  })
  .superRefine((server, context) => {
    if (server.transport === 'http' && !/^https?:\/\//.test(server.url ?? '')) {
      context.addIssue({ code: 'custom', path: ['url'], message: 'Enter the http or https address of the server' });
    }
    if (server.transport === 'local' && !server.localKey) {
      context.addIssue({ code: 'custom', path: ['localKey'], message: 'Choose one of the allowed local servers' });
    }
    if (server.transport === 'local' && server.auth.type !== 'none') {
      context.addIssue({ code: 'custom', path: ['auth'], message: 'The operator configures the settings of local servers' });
    }
  });

export const updateMcpServerSchema = z
  .object({ name: z.string().trim().min(2).max(60).optional(), enabled: z.boolean().optional(), auth: authSchema.optional() })
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field to update' });

export const updateMcpToolSchema = z.object({ readOnly: z.boolean() });
export const tryToolSchema = z.object({ input: z.record(z.unknown()).default({}) });
export const finishSignInSchema = z.object({ state: z.string().min(10).max(500), code: z.string().min(1).max(4000) });
export const installPluginSchema = z.object({ config: z.record(z.string().max(4000)).default({}) });
export const updatePluginSchema = z
  .object({ enabled: z.boolean().optional(), acceptVersion: z.string().max(20).optional() })
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field to update' });
