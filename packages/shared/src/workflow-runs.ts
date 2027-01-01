import { CronExpressionParser } from 'cron-parser';
import { Prisma, type PrismaClient, type Workflow } from '@prisma/client';
import { AUTO_PROVIDER } from './routing.js';
import { roleHasPermission } from './rbac.js';
import { readWorkflowInput, workflowDefinitionSchema, type WorkflowDefinition } from './workflow.js';

/** Runs of a workflow need an agent row. This one is hidden, disabled and has no tools. */
export const WORKFLOW_AGENT_ID = 'system-workflow';
export const WORKFLOW_APPROVAL = 'workflow_approval';
export type WorkflowTrigger = 'manual' | 'test' | 'schedule' | 'webhook';

export const MIN_SCHEDULE_MINUTES = 5;

/** The next start after `from`. Throws when the text is not a schedule. */
export function nextScheduleTime(cron: string, timezone: string, from = new Date()): Date {
  return CronExpressionParser.parse(cron, { tz: timezone, currentDate: from }).next().toDate();
}

/** Says what is wrong with a schedule, or null. */
export function scheduleProblem(cron: string, timezone: string): string | null {
  if (cron.trim().split(/\s+/).length !== 5) return 'A schedule has five parts: minute, hour, day, month and weekday.';
  try {
    const expression = CronExpressionParser.parse(cron, { tz: timezone });
    let previous = expression.next().getTime();
    for (let index = 0; index < 20; index += 1) {
      const next = expression.next().getTime();
      if (next - previous < MIN_SCHEDULE_MINUTES * 60 * 1000) return `Leave at least ${MIN_SCHEDULE_MINUTES} minutes between two starts.`;
      previous = next;
    }
    return null;
  } catch (error) {
    return `This schedule cannot be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Saves a run with a copy of the definition, so later edits cannot change it. The caller puts it in the queue. */
export async function createWorkflowRun(
  prisma: PrismaClient,
  workflow: Pick<Workflow, 'id' | 'name' | 'projectId'>,
  options: {
    definition: WorkflowDefinition;
    /** Null for a test of the draft. */
    version: number | null;
    trigger: WorkflowTrigger;
    input: Record<string, unknown>;
    userId: string;
    /** The same webhook delivery can start only one run. */
    dedupeKey?: string;
  },
): Promise<string> {
  const { definition, version, trigger, input, userId, dedupeKey } = options;
  // Two first runs can start at the same moment.
  await prisma.agentProfile.createMany({
    skipDuplicates: true,
    data: {
      id: WORKFLOW_AGENT_ID,
      name: 'Workflow',
      description: 'Used by workflow runs.',
      systemPrompt: 'You complete one step of a workflow. Give only the result of this step.',
      provider: AUTO_PROVIDER,
      model: AUTO_PROVIDER,
      enabled: false,
      system: true,
    },
  });
  return prisma.$transaction(async (tx) => {
    const task = await tx.task.create({
      data: { projectId: workflow.projectId, agentId: WORKFLOW_AGENT_ID, title: workflow.name, description: '', status: 'queued', createdById: userId },
    });
    const run = await tx.agentRun.create({
      data: {
        taskId: task.id,
        projectId: workflow.projectId,
        agentId: WORKFLOW_AGENT_ID,
        kind: 'workflow',
        workflowId: workflow.id,
        input: { title: workflow.name, params: input } as Prisma.InputJsonValue,
        createdById: userId,
        workflowRun: {
          create: {
            version,
            trigger,
            definition: definition as unknown as Prisma.InputJsonValue,
            input: input as Prisma.InputJsonValue,
            dedupeKey,
            steps: { create: definition.nodes.map(({ id }, position) => ({ nodeId: id, position })) },
          },
        },
        logs: { create: { level: 'info', message: version === null ? 'Test of the draft queued.' : `Version ${version} queued (${trigger}).` } },
      },
    });
    return run.id;
  });
}

/** Starts the published version for a schedule or a webhook, with the access of the person who published it. */
export async function startPublished(
  prisma: PrismaClient,
  workflow: Workflow,
  trigger: 'schedule' | 'webhook',
  values?: Record<string, unknown>,
  dedupeKey?: string,
): Promise<{ runId: string } | { problem: string; cause: 'input' | 'setup' }> {
  const setup = (problem: string) => ({ problem, cause: 'setup' as const });
  const version = await prisma.workflowVersion.findFirst({ where: { workflowId: workflow.id, version: workflow.publishedVersion ?? 0 } });
  const definition = workflowDefinitionSchema.safeParse(version?.definition);
  const first = definition.data?.nodes.find((node) => node.type === 'trigger');
  if (!version || !definition.success || first?.type !== 'trigger' || first.config.kind !== trigger) return setup(`The published version has no ${trigger}.`);
  const member = workflow.publishedById
    ? await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: workflow.workspaceId, userId: workflow.publishedById } } })
    : null;
  if (!member || !roleHasPermission(member.role, 'tasks.create')) {
    return setup('The person who published this workflow may no longer start tasks here. Publish it again.');
  }
  const input = readWorkflowInput(definition.data, values ?? first.config.defaults);
  if ('problems' in input) return { problem: input.problems.join(' '), cause: 'input' };
  return {
    runId: await createWorkflowRun(prisma, workflow, { definition: definition.data, version: version.version, trigger, input: input.input, userId: member.userId, dedupeKey }),
  };
}

/** The start time of the next scheduled run, or null when the workflow has no schedule. */
export function nextRunOf(definition: WorkflowDefinition, from = new Date()): Date | null {
  const first = definition.nodes.find((node) => node.type === 'trigger');
  return first?.type === 'trigger' && first.config.kind === 'schedule' ? nextScheduleTime(first.config.cron, first.config.timezone, from) : null;
}
