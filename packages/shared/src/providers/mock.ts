import type {
  CompleteOptions,
  LlmProvider,
  LlmRequest,
  LlmResponse,
  ProviderConfigSummary,
} from './types.js';

import type { TeamPlan } from '../plan.js';

/** Model name used by the mock provider. Not a real model. */
export const MOCK_MODEL = 'mock-orchestrator';

const SEARCH_INTENT = /(^|\s)(\/search\b|search:|web[\s_-]?search\b|search the web\b|search for\b|look up\b)/i;

function extractSearchQuery(text: string): string {
  const match = text.match(
    /(?:search:|web[\s_-]?search[:\s]+|search the web for|search for|look up|please search(?: for)?)\s*(.+)$/i,
  );
  const query = (match?.[1] ?? text).split(/\r?\n/)[0]?.trim() ?? text.trim();
  return query.slice(0, 400) || text.slice(0, 400);
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

/** Two parallel steps and one that combines them, so the whole team flow can be tried without a real model. */
function mockPlan(request: LlmRequest): TeamPlan {
  const agents = request.planAgents ?? [];
  const agent = (index: number) => agents[index % agents.length] ?? '';
  const goal = truncate(request.messages[0]?.content ?? '', 1000);
  return {
    objective: `Mock plan for: ${truncate(goal.replace(/\s+/g, ' '), 200)}`,
    steps: [
      { key: 'first', title: 'First part', instructions: goal, agent: agent(0), dependsOn: [], expectedOutput: 'A draft' },
      { key: 'second', title: 'Second part', instructions: goal, agent: agent(1), dependsOn: [], expectedOutput: 'A draft' },
      {
        key: 'combine',
        title: 'Combine both parts',
        instructions: 'Combine the earlier results.',
        agent: agent(2),
        dependsOn: ['first', 'second'],
        expectedOutput: 'One result',
      },
    ],
  };
}

/**
 * Deterministic local provider used for development and tests.
 * It never calls the network. It requests web_search when the task text asks
 * for a web search and the tool is available to the agent.
 */
export class MockProvider implements LlmProvider {
  readonly name = 'mock' as const;

  isConfigured(): boolean {
    return true;
  }

  configSummary(): ProviderConfigSummary {
    return {
      name: 'mock',
      label: 'Mock provider (local development)',
      configured: true,
      baseUrl: null,
      defaultModel: MOCK_MODEL,
      missing: [],
      notes: 'Deterministic local provider. No credentials or network calls are needed.',
    };
  }

  async complete(request: LlmRequest, _options?: CompleteOptions): Promise<LlmResponse> {
    const model = request.model || MOCK_MODEL;
    const reply = (content: string): LlmResponse => ({
      content,
      toolCalls: [],
      stopReason: 'end_turn',
      provider: 'mock',
      model,
    });
    if (request.purpose === 'plan') return reply(JSON.stringify(mockPlan(request)));
    if (request.purpose === 'summary') {
      return reply(`Mock provider summary of the team's results:\n${truncate(request.messages[0]?.content ?? '', 3000)}`);
    }
    const toolMessages = request.messages.filter((message) => message.role === 'tool');
    const lastUserMessage = [...request.messages].reverse().find((message) => message.role === 'user');
    const userText = lastUserMessage?.content ?? '';
    const searchToolAvailable = (request.tools ?? []).some((tool) => tool.name === 'web_search');

    if (toolMessages.length > 0) {
      const summaries = toolMessages
        .map((message) => `[${message.name ?? 'tool'}] ${message.content}`)
        .join('\n');
      return {
        content: `Mock provider summary based on tool results:\n${truncate(summaries, 1500)}`,
        toolCalls: [],
        stopReason: 'end_turn',
        provider: 'mock',
        model,
      };
    }

    if (searchToolAvailable && SEARCH_INTENT.test(userText)) {
      return {
        content: '',
        toolCalls: [
          {
            id: 'mock_call_1',
            name: 'web_search',
            input: { query: extractSearchQuery(userText), maxResults: 5 },
          },
        ],
        stopReason: 'tool_use',
        provider: 'mock',
        model,
      };
    }

    const snippet = truncate(userText.replace(/\s+/g, ' ').trim(), 300);
    return {
      content: `Mock provider response: I received the task "${snippet}". No tool call was requested. Configure a real provider (anthropic) on the agent profile to use a real language model.`,
      toolCalls: [],
      stopReason: 'end_turn',
      provider: 'mock',
      model,
    };
  }
}
