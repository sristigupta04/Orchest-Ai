import type { ProviderName } from './status.js';

/** Model routing rules. Pure functions, so every decision can be tested and explained. */

export const TASK_CLASSES = ['general', 'coding', 'research', 'writing', 'analysis'] as const;
export type TaskClass = (typeof TASK_CLASSES)[number];

/** Agent provider value that means "use the workspace routes". */
export const AUTO_PROVIDER = 'auto';

export interface ModelChoice {
  provider: ProviderName;
  model: string;
}

export interface RouteCandidate extends ModelChoice {
  reason: string;
}

const CLASS_WORDS: Record<Exclude<TaskClass, 'general'>, RegExp> = {
  coding: /\b(code|bug|debug|refactor|function|repository|repo|typescript|javascript|python|sql|unit tests?|compile|pull request)\b/gi,
  research: /\b(research|search|find out|sources?|competitors?|investigate|latest|look up|market)\b/gi,
  writing: /\b(write|draft|blog|article|email|newsletter|copy|rewrite|proofread|post|script|translate)\b/gi,
  analysis: /\b(analy[sz]e|analysis|data|csv|spreadsheet|metrics?|trends?|forecast|calculate|statistics)\b/gi,
};

/** Counts indicative words. A simple, predictable rule: ties and no matches give "general". */
export function classifyTask(text: string): TaskClass {
  const scores = Object.entries(CLASS_WORDS).map(
    ([name, pattern]) => [name as TaskClass, new Set((text.match(pattern) ?? []).map((w) => w.toLowerCase())).size] as const,
  );
  scores.sort((a, b) => b[1] - a[1]);
  const [best, second] = scores;
  return best && best[1] > 0 && best[1] !== second?.[1] ? best[0] : 'general';
}

export function routeCandidates(input: {
  agent: { provider: string; model: string; fallbacks: ModelChoice[] };
  routes: Array<ModelChoice & { taskClass: string; position: number }>;
  taskClass: TaskClass;
}): RouteCandidate[] {
  const { agent, routes, taskClass } = input;
  if (agent.provider !== AUTO_PROVIDER) {
    return [
      { provider: agent.provider as ProviderName, model: agent.model, reason: 'main model of the agent' },
      ...agent.fallbacks.map((choice, index) => ({ ...choice, reason: `fallback ${index + 1} of the agent` })),
    ];
  }
  const forClass = (name: TaskClass) =>
    routes
      .filter((route) => route.taskClass === name)
      .sort((a, b) => a.position - b.position)
      .map(({ provider, model }, index) => ({
        provider,
        model,
        reason: `choice ${index + 1} in the workspace route for ${name} tasks`,
      }));
  const specific = forClass(taskClass);
  return specific.length > 0 ? specific : forClass('general');
}

/** Moves providers with repeated recent failures to the end. They are still tried last. */
export function preferHealthy(candidates: RouteCandidate[], unhealthy: ReadonlySet<string>): RouteCandidate[] {
  return [
    ...candidates.filter((candidate) => !unhealthy.has(candidate.provider)),
    ...candidates
      .filter((candidate) => unhealthy.has(candidate.provider))
      .map((candidate) => ({ ...candidate, reason: `${candidate.reason}, tried last because it failed repeatedly` })),
  ];
}
