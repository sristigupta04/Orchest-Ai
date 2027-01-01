import { z } from 'zod';
import { ToolError } from '../tools/types.js';
import { callJson, type PluginContext, type PluginManifest } from './types.js';

const API = 'https://www.googleapis.com';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';

async function google<T>(context: PluginContext, url: string, method = 'GET', body?: unknown): Promise<T> {
  const { access_token: token } = await callJson<{ access_token: string }>(context, 'Google sign-in', 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: context.config.refreshToken ?? '',
      client_id: context.env.GOOGLE_CLIENT_ID ?? '',
      client_secret: context.env.GOOGLE_CLIENT_SECRET ?? '',
    }).toString(),
  });
  return callJson<T>(context, 'Google', url, { method, headers: { authorization: `Bearer ${token}` }, body });
}

const object = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const time = z.string().datetime({ offset: true });
const eventSchema = z.object({ id: z.string(), title: z.string(), start: z.string(), end: z.string(), link: z.string() });
interface CalendarEvent {
  id: string;
  summary?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}
const shapeEvent = (event: CalendarEvent) => ({
  id: event.id,
  title: event.summary ?? '',
  start: event.start?.dateTime ?? event.start?.date ?? '',
  end: event.end?.dateTime ?? event.end?.date ?? '',
  link: event.htmlLink ?? '',
});

/** Line breaks in a header would let text add more recipients. */
const headerText = z.string().trim().min(1).max(200).regex(/^[^\r\n]*$/, 'Use one line');

export const googlePlugin: PluginManifest = {
  id: 'google',
  name: 'Google Workspace',
  version: '1.0.0',
  description: 'Calendar, Gmail and Drive of one Google account.',
  category: 'productivity',
  website: 'https://console.cloud.google.com/apis/credentials',
  setup: [
    'The operator creates an OAuth client (type "Web application") in the Google Cloud console and turns on the Calendar, Gmail and Drive APIs.',
    'The operator sets GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET and adds the redirect address shown here.',
    'Everyone who can start tasks in this workspace can then let agents read this account. Use a shared account, not your personal one.',
  ],
  fields: [],
  oauth: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: [
      'openid',
      'email',
      `${API}/auth/calendar.events`,
      `${API}/auth/gmail.readonly`,
      `${API}/auth/gmail.send`,
      `${API}/auth/drive.readonly`,
    ],
    params: { access_type: 'offline', prompt: 'consent' },
    clientIdEnv: 'GOOGLE_CLIENT_ID',
    clientSecretEnv: 'GOOGLE_CLIENT_SECRET',
  },
  tools: [
    {
      name: 'google_calendar_list',
      version: '1',
      access: 'read',
      description: 'List calendar events between two times.',
      inputSchema: object({ from: { type: 'string', description: 'For example 2027-01-31T09:00:00Z' }, to: { type: 'string' } }, ['from', 'to']),
      inputValidator: z.object({ from: time, to: time }).strict(),
      outputValidator: z.object({ events: z.array(eventSchema) }),
      permissions: ['google:calendar:read'],
      async run(input: { from: string; to: string }, context) {
        const query = new URLSearchParams({ timeMin: input.from, timeMax: input.to, singleEvents: 'true', orderBy: 'startTime', maxResults: '50' });
        const { items = [] } = await google<{ items?: CalendarEvent[] }>(context, `${API}/calendar/v3/calendars/primary/events?${query}`);
        return { output: { events: items.map(shapeEvent) }, summary: `Listed ${items.length} calendar events.` };
      },
    },
    {
      name: 'google_calendar_create',
      version: '1',
      access: 'write',
      description: 'Create a calendar event without guests. Always needs approval.',
      inputSchema: object({ title: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, description: { type: 'string' } }, ['title', 'start', 'end']),
      inputValidator: z.object({ title: z.string().trim().min(1).max(200), start: time, end: time, description: z.string().max(4000).default('') }).strict(),
      outputValidator: eventSchema,
      permissions: ['google:calendar:write'],
      async run(input: { title: string; start: string; end: string; description: string }, context) {
        const event = await google<CalendarEvent>(context, `${API}/calendar/v3/calendars/primary/events`, 'POST', {
          summary: input.title,
          description: input.description,
          start: { dateTime: input.start },
          end: { dateTime: input.end },
        });
        return { output: shapeEvent(event), summary: `Created the event "${input.title}".` };
      },
    },
    {
      name: 'gmail_search',
      version: '1',
      access: 'read',
      description: 'Search Gmail with Gmail search words. Returns sender, subject, date and a short extract of up to 10 messages.',
      inputSchema: object({ query: { type: 'string', description: 'For example: from:anna newer_than:7d' } }, ['query']),
      inputValidator: z.object({ query: z.string().trim().min(1).max(300) }).strict(),
      outputValidator: z.object({ messages: z.array(z.object({ id: z.string(), from: z.string(), subject: z.string(), date: z.string(), extract: z.string() })) }),
      permissions: ['google:gmail:read'],
      async run(input: { query: string }, context) {
        const { messages = [] } = await google<{ messages?: Array<{ id: string }> }>(context, `${GMAIL}/messages?${new URLSearchParams({ q: input.query, maxResults: '10' })}`);
        type Message = { id: string; snippet?: string; payload?: { headers?: Array<{ name: string; value: string }> } };
        const details = await Promise.all(
          messages.map(({ id }) => google<Message>(context, `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`)),
        );
        const header = (message: Message, name: string) => message.payload?.headers?.find((item) => item.name === name)?.value ?? '';
        return {
          output: {
            messages: details.map((message) => ({
              id: message.id,
              from: header(message, 'From'),
              subject: header(message, 'Subject'),
              date: header(message, 'Date'),
              extract: message.snippet ?? '',
            })),
          },
          summary: `Found ${details.length} emails.`,
        };
      },
    },
    {
      name: 'gmail_send',
      version: '1',
      access: 'write',
      description: 'Send a plain text email to one person. Always needs approval.',
      inputSchema: object({ to: { type: 'string' }, subject: { type: 'string' }, text: { type: 'string' } }, ['to', 'subject', 'text']),
      inputValidator: z.object({ to: z.string().trim().email().max(200), subject: headerText, text: z.string().trim().min(1).max(20000) }).strict(),
      outputValidator: z.object({ id: z.string() }),
      permissions: ['google:gmail:send'],
      async run(input: { to: string; subject: string; text: string }, context) {
        const message = [
          `To: ${input.to}`,
          `Subject: =?UTF-8?B?${Buffer.from(input.subject).toString('base64')}?=`,
          'Content-Type: text/plain; charset=UTF-8',
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from(input.text).toString('base64'),
        ].join('\r\n');
        const { id } = await google<{ id: string }>(context, `${GMAIL}/messages/send`, 'POST', { raw: Buffer.from(message).toString('base64url') });
        return { output: { id }, summary: `Sent an email to ${input.to}.` };
      },
    },
    {
      name: 'google_drive_search',
      version: '1',
      access: 'read',
      description: 'Search files in Google Drive by their text.',
      inputSchema: object({ query: { type: 'string' } }, ['query']),
      inputValidator: z.object({ query: z.string().trim().min(1).max(200) }).strict(),
      outputValidator: z.object({ files: z.array(z.object({ id: z.string(), name: z.string(), type: z.string(), link: z.string() })) }),
      permissions: ['google:drive:read'],
      async run(input: { query: string }, context) {
        const text = input.query.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
        const query = new URLSearchParams({ q: `fullText contains '${text}' and trashed = false`, pageSize: '20', fields: 'files(id,name,mimeType,webViewLink)' });
        type File = { id: string; name: string; mimeType: string; webViewLink?: string };
        const { files } = await google<{ files: File[] }>(context, `${API}/drive/v3/files?${query}`);
        return {
          output: { files: files.map(({ id, name, mimeType, webViewLink }) => ({ id, name, type: mimeType, link: webViewLink ?? '' })) },
          summary: `Found ${files.length} files in Google Drive.`,
        };
      },
    },
    {
      name: 'google_drive_read',
      version: '1',
      access: 'read',
      description: 'Read the text of a Google Doc found with google_drive_search.',
      inputSchema: object({ fileId: { type: 'string' } }, ['fileId']),
      inputValidator: z.object({ fileId: z.string().regex(/^[\w-]{10,100}$/) }).strict(),
      outputValidator: z.object({ text: z.string() }),
      permissions: ['google:drive:read'],
      async run(input: { fileId: string }, context) {
        const text = await google<unknown>(context, `${API}/drive/v3/files/${input.fileId}/export?mimeType=text/plain`);
        return { output: { text: String(text).slice(0, 100000) }, summary: 'Read a Google Doc.' };
      },
    },
  ],
  async check(context) {
    if (!context.config.refreshToken) throw new ToolError('PLUGIN_AUTH_FAILED', 'Sign in with Google first.');
    return (await google<{ email: string }>(context, `${API}/oauth2/v3/userinfo`)).email;
  },
};
