import { z } from 'zod';
import { ToolError } from '../tools/types.js';
import { callJson, type PluginContext, type PluginManifest } from './types.js';

const channelSchema = z.object({ id: z.string(), name: z.string(), topic: z.string() });

/** Slack answers problems with HTTP 200 and ok: false. */
async function slack<T>(context: PluginContext, method: string, body: Record<string, unknown> = {}): Promise<T> {
  const query = new URLSearchParams(Object.fromEntries(Object.entries(body).map(([key, value]) => [key, String(value)])));
  const result = await callJson<{ ok: boolean; error?: string } & T>(context, 'Slack', `https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${context.config.token}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: query.toString(),
  });
  if (!result.ok) {
    const auth = ['invalid_auth', 'not_authed', 'token_revoked', 'account_inactive'].includes(result.error ?? '');
    throw new ToolError(auth ? 'PLUGIN_AUTH_FAILED' : 'TOOL_PROVIDER_ERROR', `Slack refused the request: ${result.error ?? 'unknown error'}`);
  }
  return result;
}

export const slackPlugin: PluginManifest = {
  id: 'slack',
  name: 'Slack',
  version: '1.0.0',
  description: 'List public channels and send messages as a bot.',
  category: 'communication',
  website: 'https://api.slack.com/apps',
  setup: [
    'Create an app at api.slack.com/apps.',
    'Under "OAuth & Permissions", add the bot scopes channels:read and chat:write.',
    'Install the app in your Slack workspace and copy the bot token.',
    'Invite the bot to each channel it may write to.',
  ],
  fields: [
    { key: 'token', label: 'Bot token', hint: 'Starts with xoxb-', secret: true, validator: z.string().trim().regex(/^xoxb-\S{10,300}$/, 'A bot token starts with xoxb-') },
  ],
  tools: [
    {
      name: 'slack_list_channels',
      version: '1',
      access: 'read',
      description: 'List the public channels of the connected Slack workspace.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      inputValidator: z.object({}),
      outputValidator: z.object({ channels: z.array(channelSchema) }),
      permissions: ['slack:read'],
      async run(_input, context) {
        type Channels = { channels: Array<{ id: string; name: string; topic?: { value: string } }> };
        const { channels } = await slack<Channels>(context, 'conversations.list', { exclude_archived: true, limit: 200 });
        return {
          output: { channels: channels.map(({ id, name, topic }) => ({ id, name, topic: topic?.value ?? '' })) },
          summary: `Listed ${channels.length} Slack channels.`,
        };
      },
    },
    {
      name: 'slack_send_message',
      version: '1',
      access: 'write',
      description: 'Send a message to a Slack channel. Always needs approval.',
      inputSchema: {
        type: 'object',
        properties: { channel: { type: 'string', description: 'Channel ID or #name.' }, text: { type: 'string', maxLength: 4000 } },
        required: ['channel', 'text'],
        additionalProperties: false,
      },
      inputValidator: z.object({ channel: z.string().trim().min(1).max(100), text: z.string().trim().min(1).max(4000) }).strict(),
      outputValidator: z.object({ channel: z.string(), messageId: z.string() }),
      permissions: ['slack:write'],
      async run(input: { channel: string; text: string }, context) {
        const sent = await slack<{ channel: string; ts: string }>(context, 'chat.postMessage', input);
        return { output: { channel: sent.channel, messageId: sent.ts }, summary: `Sent a Slack message to ${input.channel}.` };
      },
    },
  ],
  async check(context) {
    const { team, user } = await slack<{ team: string; user: string }>(context, 'auth.test');
    return `${user} in ${team}`;
  },
};

export const discordPlugin: PluginManifest = {
  id: 'discord',
  name: 'Discord',
  version: '1.0.0',
  description: 'Send messages to one channel through a webhook.',
  category: 'communication',
  website: 'https://support.discord.com/hc/articles/228383668',
  setup: ['In Discord, open the channel settings and choose Integrations, then Webhooks.', 'Create a webhook and copy its URL.'],
  fields: [
    {
      key: 'webhookUrl',
      label: 'Webhook URL',
      hint: 'Anyone with this URL can write to the channel, so it is stored encrypted.',
      secret: true,
      validator: z.string().trim().regex(/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/, 'This is not a Discord webhook URL'),
    },
  ],
  tools: [
    {
      name: 'discord_send_message',
      version: '1',
      access: 'write',
      description: 'Send a message to the connected Discord channel. Always needs approval.',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string', maxLength: 2000 } },
        required: ['text'],
        additionalProperties: false,
      },
      inputValidator: z.object({ text: z.string().trim().min(1).max(2000) }).strict(),
      outputValidator: z.object({ messageId: z.string() }),
      permissions: ['discord:write'],
      async run(input: { text: string }, context) {
        const sent = await callJson<{ id: string }>(context, 'Discord', `${context.config.webhookUrl}?wait=true`, {
          method: 'POST',
          // Without this, a message could notify everyone on the server.
          body: { content: input.text, allowed_mentions: { parse: [] } },
        });
        return { output: { messageId: sent.id }, summary: 'Sent a Discord message.' };
      },
    },
  ],
  async check(context) {
    return (await callJson<{ name: string }>(context, 'Discord', context.config.webhookUrl!)).name;
  },
};
