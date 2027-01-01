import type { LlmToolSpec } from '../providers/types.js';
import type { OrchestTool, ToolEnv } from './types.js';
import { githubListFilesTool, githubReadFileTool } from './github.js';
import { webSearchTool } from './web-search.js';
import { readWebPageTool } from './web-page.js';
import { rememberTool, searchKnowledgeTool, searchPastResultsTool } from './workspace-data.js';
import { httpGetTool, httpSendTool } from './http.js';
import { browserReadTool, browserSubmitFormTool } from './browser.js';

export * from './types.js';
export * from './rules.js';
export * from './web-access.js';
export type { WorkspaceData } from './workspace-data.js';
export { httpGetTool, httpSendTool, rememberTool, searchKnowledgeTool, searchPastResultsTool, readWebPageTool, browserReadTool, browserSubmitFormTool };
export {
  webSearchTool,
  webSearchInputSchema,
  WEB_SEARCH_TOOL_NAME,
  DEFAULT_TAVILY_API_URL,
  DEFAULT_TAVILY_TIMEOUT_MS,
} from './web-search.js';
export type { WebSearchInput, WebSearchOutput, TavilyResult } from './web-search.js';
export {
  githubListFilesTool,
  githubReadFileTool,
  GITHUB_LIST_FILES_TOOL_NAME,
  GITHUB_READ_FILE_TOOL_NAME,
} from './github.js';

/** Code registry of executable tools. Metadata overrides live in the database. */
export class ToolRegistry {
  private readonly tools = new Map<string, OrchestTool>();

  constructor(tools: OrchestTool[] = []) {
    for (const tool of tools) this.register(tool);
  }

  register(tool: OrchestTool): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered`);
    }
    this.tools.set(tool.name, tool);
  }

  get(name: string): OrchestTool | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): OrchestTool[] {
    return [...this.tools.values()];
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  /** Builds LLM tool specs for the given allowed tool names. */
  toToolSpecs(names: string[]): LlmToolSpec[] {
    const specs: LlmToolSpec[] = [];
    for (const name of names) {
      const tool = this.tools.get(name);
      if (!tool || !tool.enabled) continue;
      specs.push({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema });
    }
    return specs;
  }

  missingConfig(name: string, env: ToolEnv): string[] {
    const tool = this.tools.get(name);
    if (!tool) return [];
    return tool.requiredEnv.filter((variable) => !env[variable] || env[variable]?.trim() === '');
  }
}

export const defaultToolRegistry = new ToolRegistry([
  webSearchTool,
  readWebPageTool,
  browserReadTool,
  browserSubmitFormTool,
  httpGetTool,
  httpSendTool,
  searchKnowledgeTool,
  searchPastResultsTool,
  rememberTool,
  githubListFilesTool,
  githubReadFileTool,
]);
