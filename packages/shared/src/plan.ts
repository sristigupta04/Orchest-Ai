import { z } from 'zod';

/** The contract between the planner model and the team runner. */

export const MAX_PLAN_STEPS = 8;
export const TEAM_PLAN_APPROVAL = 'team_plan';

export const teamPlanSchema = z.object({
  objective: z.string().trim().min(1).max(2000),
  steps: z
    .array(
      z.object({
        key: z.string().trim().regex(/^[a-z0-9_-]{1,40}$/, 'Use lowercase letters, numbers, - and _'),
        title: z.string().trim().min(1).max(160),
        instructions: z.string().trim().min(1).max(4000),
        agent: z.string().trim().min(1).max(80),
        dependsOn: z.array(z.string().trim()).max(MAX_PLAN_STEPS).default([]),
        expectedOutput: z.string().trim().max(1000).default(''),
      }),
    )
    .min(1)
    .max(MAX_PLAN_STEPS),
});
export type TeamPlan = z.infer<typeof teamPlanSchema>;

/** Returns what is wrong with a plan, or an empty list. */
export function planProblems(plan: TeamPlan, agentNames: readonly string[]): string[] {
  const problems: string[] = [];
  const byKey = new Map(plan.steps.map((step) => [step.key, step]));
  if (byKey.size !== plan.steps.length) problems.push('Step keys must be unique.');
  for (const step of plan.steps) {
    if (!agentNames.includes(step.agent)) problems.push(`Step "${step.key}" uses unknown agent "${step.agent}".`);
    for (const dependency of step.dependsOn) {
      if (!byKey.has(dependency)) problems.push(`Step "${step.key}" depends on unknown step "${dependency}".`);
    }
  }
  const done = new Set<string>();
  for (let progress = true; progress; ) {
    progress = false;
    for (const step of plan.steps) {
      if (!done.has(step.key) && step.dependsOn.every((key) => done.has(key) || !byKey.has(key))) {
        done.add(step.key);
        progress = true;
      }
    }
  }
  if (done.size < byKey.size) problems.push('Steps depend on each other in a circle.');
  return problems;
}

/** Reads a plan from model text, with or without a Markdown code fence around it. */
export function parseTeamPlan(text: string, agentNames: readonly string[]): { plan: TeamPlan } | { problems: string[] } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { problems: ['The answer is not valid JSON.'] };
  }
  const parsed = teamPlanSchema.safeParse(raw);
  if (!parsed.success) {
    return { problems: parsed.error.issues.slice(0, 8).map((issue) => `${issue.path.join('.')}: ${issue.message}`) };
  }
  const problems = planProblems(parsed.data, agentNames);
  return problems.length > 0 ? { problems } : { plan: parsed.data };
}
