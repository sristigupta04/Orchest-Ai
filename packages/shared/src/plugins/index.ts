import { discordPlugin, slackPlugin } from './communication.js';
import { googlePlugin } from './google.js';
import { notionPlugin } from './notion.js';
import type { PluginManifest, PluginTool } from './types.js';

export * from './types.js';

export const PLUGINS: readonly PluginManifest[] = [slackPlugin, discordPlugin, notionPlugin, googlePlugin];

export function findPlugin(id: string): PluginManifest | undefined {
  return PLUGINS.find((plugin) => plugin.id === id);
}

export function findPluginTool(name: string): { plugin: PluginManifest; tool: PluginTool } | undefined {
  for (const plugin of PLUGINS) {
    const tool = plugin.tools.find((candidate) => candidate.name === name);
    if (tool) return { plugin, tool };
  }
  return undefined;
}
