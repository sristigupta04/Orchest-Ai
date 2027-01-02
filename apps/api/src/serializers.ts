/**
 * Shapes Prisma results into the flat API contract shapes used by the frontend.
 */

interface NamedEntity {
  id?: string;
  name?: string;
  title?: string;
}

interface RunWithRelations {
  task?: NamedEntity | null;
  project?: NamedEntity | null;
  agent?: NamedEntity | null;
  [key: string]: unknown;
}

export function shapeRun<T extends RunWithRelations>(run: T) {
  const { task, project, agent, ...rest } = run;
  return {
    ...rest,
    taskTitle: task?.title ?? undefined,
    projectName: project?.name ?? undefined,
    agentName: agent?.name ?? undefined,
    ...(agent ? { agent } : {}),
  };
}

export const runSummaryInclude = {
  task: { select: { id: true, title: true } },
  project: { select: { id: true, name: true } },
  agent: { select: { id: true, name: true } },
} as const;

export const agentInclude = {
  skills: { select: { skillId: true, version: true, skill: { select: { name: true, enabled: true } } } },
} as const;

interface AgentWithSkills {
  skills: Array<{ skillId: string; version: number | null; skill: { name: string; enabled: boolean } }>;
}

export function shapeAgent<T extends AgentWithSkills>(agent: T) {
  return {
    ...agent,
    skills: agent.skills.map(({ skill, ...assignment }) => ({ ...assignment, ...skill })),
  };
}

interface ApprovalWithRun {
  run?: RunWithRelations | null;
  [key: string]: unknown;
}

export function shapeApproval<T extends ApprovalWithRun>(approval: T) {
  const { run, ...rest } = approval;
  return {
    ...rest,
    ...(run ? { run: shapeRun(run) } : {}),
  };
}

export const approvalRunInclude = {
  run: { include: runSummaryInclude },
} as const;

export interface ShapeableUser {
  id: string;
  email: string;
  name: string;
  role: string;
  createdAt: Date;
}

export function shapeUser(user: ShapeableUser) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}
