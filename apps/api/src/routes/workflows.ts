import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Prisma, Workflow } from '@prisma/client';
import { z } from 'zod';
import {
  defaultToolRegistry,
  idParamSchema,
  isTerminalRunStatus,
  newNode,
  readWorkflowInput,
  TRIGGER_ID,
  WORKFLOW_TEMPLATES,
  workflowDefinitionSchema,
  workflowProblems,
  type WorkflowDefinition,
  type WorkflowProblem,
  type WorkspacePermission,
} from '@orchestai/shared';
import { createWorkflowRun, decryptSecret, encryptSecret, nextRunOf, scheduleProblem, secretLast4, startPublished } from '@orchestai/shared/node';
import { badRequest, conflict, notFound, serviceUnavailable, unauthorized } from '../errors.js';
import { parseInput } from '../lib/parse.js';
import { currentWorkspace, recordAudit, requireProject, requireRun, requireWorkspace, visibleAgents } from '../services/access.js';
import { runSummaryInclude, shapeRun } from '../serializers.js';
import { toolCatalog } from '../services/tools.js';

const MAX_WORKFLOWS = 200;
const WEBHOOK_WINDOW_MS = 5 * 60 * 1000;

const name = z.string().trim().min(1).max(120);
const description = z.string().trim().max(1000);
const createSchema = z.object({
  projectId: z.string().min(1).max(64),
  name,
  description: description.default(''),
  templateId: z.string().max(64).optional(),
});
const updateSchema = z.object({
  name: name.optional(),
  description: description.optional(),
  draft: workflowDefinitionSchema.optional(),
  /** The revision the change is based on. */
  revision: z.number().int(),
});
const publishSchema = z.object({ note: z.string().trim().max(300).default(''), revision: z.number().int() });
const runSchema = z.object({ draft: z.boolean().default(false), input: z.record(z.unknown()).default({}) });
const versionParams = z.object({ id: z.string().min(1).max(64), version: z.coerce.number().int().min(1) });
const apiKeySchema = z.object({
  name: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,59}$/i, 'Use letters, numbers, - and _'),
  host: z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/, 'Enter only the host, for example api.example.com'),
  header: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,60}$/, 'Enter the name of a header')
    .refine((value) => !/^(host|cookie|connection|content-.*|transfer-encoding)$/i.test(value), 'This header cannot hold a key')
    .default('Authorization'),
  value: z.string().trim().min(8).max(4000).regex(/^[\x20-\x7e]+$/, 'The key has characters that do not fit in a header'),
});

const emptyDefinition = (): WorkflowDefinition => ({
  nodes: [newNode('trigger', TRIGGER_ID, 'Start', { x: 0, y: 0 }), newNode('end', 'end', 'Result', { x: 580, y: 0 })],
  edges: [],
});
const triggerOf = (definition: WorkflowDefinition) => {
  const node = definition.nodes.find(({ type }) => type === 'trigger');
  return node?.type === 'trigger' ? node.config : null;
};

export async function workflowRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: app.authenticate };

  function encryptionKey(): Buffer {
    if (!app.integrations.key) throw serviceUnavailable('ENCRYPTION_NOT_CONFIGURED', 'Set CONNECTION_ENCRYPTION_KEY on the server to save keys');
    return app.integrations.key;
  }

  async function findWorkflow(userId: string, id: string, permission: WorkspacePermission = 'workspace.read'): Promise<Workflow> {
    const workflow = await app.prisma.workflow.findUnique({ where: { id } });
    if (!workflow) throw notFound('Workflow');
    await requireWorkspace(app, userId, workflow.workspaceId, permission, 'Workflow');
    return workflow;
  }

  /** The checks of the editor, plus those that need the database. */
  async function problemsOf(workspaceId: string, userId: string, definition: WorkflowDefinition): Promise<WorkflowProblem[]> {
    const problems = workflowProblems(definition);
    const agentIds = definition.nodes.flatMap((node) => (node.type === 'agent' ? [node.config.agentId] : node.type === 'planner' ? node.config.agentIds : [])).filter(Boolean);
    const toolNames = definition.nodes.flatMap((node) => (node.type === 'tool' || node.type === 'mcp' ? [node.config.tool] : [])).filter(Boolean);
    const keyNames = definition.nodes.flatMap((node) => (node.type === 'api' && node.config.key ? [node.config.key] : []));
    const [agents, tools, keys] = await Promise.all([
      app.prisma.agentProfile.findMany({ where: { id: { in: agentIds }, enabled: true, ...visibleAgents(workspaceId) }, select: { id: true } }),
      toolNames.some((tool) => !defaultToolRegistry.has(tool)) ? toolCatalog(app, workspaceId, userId) : null,
      app.prisma.apiKey.findMany({ where: { workspaceId, name: { in: keyNames } }, select: { name: true } }),
    ]);
    const hasAgent = (id: string) => agents.some((agent) => agent.id === id);
    for (const node of definition.nodes) {
      const add = (message: string) => problems.push({ stepId: node.id, message });
      if (node.type === 'agent' && node.config.agentId && !hasAgent(node.config.agentId)) add('The agent was deleted or is disabled.');
      if (node.type === 'planner' && !node.config.agentIds.every(hasAgent)) add('An agent of the team was deleted or is disabled.');
      if ((node.type === 'tool' || node.type === 'mcp') && node.config.tool && !defaultToolRegistry.has(node.config.tool) && !tools?.has(node.config.tool)) {
        add(`The tool "${node.config.tool}" is not available.`);
      }
      if (node.type === 'api' && node.config.key && !keys.some((key) => key.name === node.config.key)) add(`There is no API key named "${node.config.key}".`);
      if (node.type === 'trigger' && node.config.kind === 'schedule' && node.config.cron.trim()) {
        const problem = scheduleProblem(node.config.cron, node.config.timezone);
        if (problem) add(problem);
      }
    }
    return problems;
  }

  function shape({ webhookSecretCiphertext, draft, ...workflow }: Workflow) {
    const definition = workflowDefinitionSchema.parse(draft);
    return { ...workflow, stepCount: definition.nodes.length, trigger: triggerOf(definition)?.kind ?? 'manual', hasWebhookSecret: webhookSecretCiphertext !== null };
  }

  async function detail(userId: string, id: string) {
    const workflow = await findWorkflow(userId, id);
    const definition = workflowDefinitionSchema.parse(workflow.draft);
    const [problems, versions, project] = await Promise.all([
      problemsOf(workflow.workspaceId, userId, definition),
      app.prisma.workflowVersion.findMany({ where: { workflowId: id }, orderBy: { version: 'desc' }, take: 50 }),
      app.prisma.project.findUniqueOrThrow({ where: { id: workflow.projectId }, select: { name: true } }),
    ]);
    const published = workflowDefinitionSchema.safeParse(versions.find(({ version }) => version === workflow.publishedVersion)?.definition);
    return {
      workflow: {
        ...shape(workflow),
        projectName: project.name,
        draft: definition,
        problems,
        /** What the published version waits for and which fields it takes. */
        publishedTrigger: published.success ? triggerOf(published.data) : null,
        changedSincePublish: !published.success || JSON.stringify(published.data) !== JSON.stringify(definition),
        webhookPath: `/hooks/workflows/${id}`,
        versions: versions.map(({ version, note, createdByEmail, createdAt }) => ({ version, note, createdByEmail, createdAt })),
      },
    };
  }

  async function assertRoom(workspaceId: string) {
    if ((await app.prisma.workflow.count({ where: { workspaceId } })) >= MAX_WORKFLOWS) {
      throw conflict('TOO_MANY_WORKFLOWS', `A workspace can have ${MAX_WORKFLOWS} workflows. Delete one first`);
    }
  }

  /** The run is saved first. If the queue is down, it must not stay "queued" for ever. */
  async function enqueue(runId: string) {
    try {
      await app.publisher.publish({ runId, kind: 'start', attempt: 0, reason: 'workflow' });
    } catch {
      const error = 'The job queue is unavailable. The workflow was not started.';
      const run = await app.prisma.agentRun.update({ where: { id: runId }, data: { status: 'failed', error, finishedAt: new Date() } });
      await app.prisma.task.update({ where: { id: run.taskId }, data: { status: 'failed' } });
      throw serviceUnavailable('QUEUE_UNAVAILABLE', `${error} Start RabbitMQ and try again`);
    }
  }

  /* ---------- Workflows ---------- */

  app.get('/workflow-templates', auth, async () => ({ templates: WORKFLOW_TEMPLATES }));

  app.get('/workflows', auth, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const workflows = await app.prisma.workflow.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { updatedAt: 'desc' },
      include: {
        project: { select: { name: true } },
        runs: { where: { parentRunId: null }, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true, createdAt: true } },
      },
    });
    return { workflows: workflows.map(({ project, runs, ...workflow }) => ({ ...shape(workflow), projectName: project.name, lastRun: runs[0] ?? null })) };
  });

  app.post('/workflows', auth, async (request, reply) => {
    const body = parseInput(createSchema, request.body);
    const user = request.user!;
    const project = await requireProject(app, user.id, body.projectId, 'agents.write');
    await assertRoom(project.workspaceId);
    const template = body.templateId ? WORKFLOW_TEMPLATES.find(({ id }) => id === body.templateId) : null;
    if (body.templateId && !template) throw notFound('Template');
    const workflow = await app.prisma.workflow.create({
      data: {
        workspaceId: project.workspaceId,
        projectId: project.id,
        name: body.name,
        description: body.description || (template?.description ?? ''),
        draft: (template?.definition ?? emptyDefinition()) as unknown as Prisma.InputJsonValue,
        createdById: user.id,
        createdByEmail: user.email,
      },
    });
    await recordAudit(app.prisma, user, { workspaceId: project.workspaceId, action: 'workflow.created', targetType: 'workflow', targetId: workflow.id, data: { name: workflow.name } });
    return reply.code(201).send(await detail(user.id, workflow.id));
  });

  app.get('/workflows/:id', auth, async (request) => detail(request.user!.id, parseInput(idParamSchema, request.params).id));

  app.patch('/workflows/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const { revision, draft, ...body } = parseInput(updateSchema, request.body);
    await findWorkflow(request.user!.id, id, 'agents.write');
    const updated = await app.prisma.workflow.updateMany({
      where: { id, revision },
      data: { ...body, ...(draft ? { draft: draft as unknown as Prisma.InputJsonValue } : {}), revision: { increment: 1 } },
    });
    if (updated.count === 0) throw conflict('WORKFLOW_CHANGED', 'Someone else changed this workflow. Reload it to see the changes');
    return detail(request.user!.id, id);
  });

  app.delete('/workflows/:id', auth, async (request, reply) => {
    const { id } = parseInput(idParamSchema, request.params);
    const workflow = await findWorkflow(request.user!.id, id, 'agents.write');
    await app.prisma.$transaction(async (tx) => {
      await tx.workflow.delete({ where: { id } });
      await recordAudit(tx, request.user!, { workspaceId: workflow.workspaceId, action: 'workflow.deleted', targetType: 'workflow', targetId: id, data: { name: workflow.name } });
    });
    return reply.code(204).send();
  });

  app.post('/workflows/:id/duplicate', auth, async (request, reply) => {
    const { id } = parseInput(idParamSchema, request.params);
    const user = request.user!;
    const source = await findWorkflow(user.id, id, 'agents.write');
    await assertRoom(source.workspaceId);
    const copy = await app.prisma.workflow.create({
      data: {
        workspaceId: source.workspaceId,
        projectId: source.projectId,
        name: `${source.name.slice(0, 113)} (copy)`,
        description: source.description,
        draft: source.draft as Prisma.InputJsonValue,
        createdById: user.id,
        createdByEmail: user.email,
      },
    });
    await recordAudit(app.prisma, user, { workspaceId: source.workspaceId, action: 'workflow.created', targetType: 'workflow', targetId: copy.id, data: { name: copy.name, copiedFrom: id } });
    return reply.code(201).send(await detail(user.id, copy.id));
  });

  /* ---------- Versions ---------- */

  app.post('/workflows/:id/publish', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const { note, revision } = parseInput(publishSchema, request.body);
    const user = request.user!;
    const workflow = await findWorkflow(user.id, id, 'agents.write');
    const definition = workflowDefinitionSchema.parse(workflow.draft);
    const problems = await problemsOf(workflow.workspaceId, user.id, definition);
    if (problems.length > 0) throw badRequest('WORKFLOW_INCOMPLETE', 'Fix the problems of this workflow first', { problems });
    await app.prisma.$transaction(async (tx) => {
      const last = await tx.workflowVersion.findFirst({ where: { workflowId: id }, orderBy: { version: 'desc' }, select: { version: true } });
      const version = (last?.version ?? 0) + 1;
      const active = workflow.active && triggerOf(definition)?.kind !== 'manual';
      const updated = await tx.workflow.updateMany({
        where: { id, revision },
        data: { publishedVersion: version, publishedById: user.id, active, nextRunAt: active ? nextRunOf(definition) : null, triggerError: null },
      });
      if (updated.count === 0) throw conflict('WORKFLOW_CHANGED', 'Someone else changed this workflow. Reload it to see the changes');
      await tx.workflowVersion.create({ data: { workflowId: id, version, definition: definition as unknown as Prisma.InputJsonValue, note, createdByEmail: user.email } });
      await recordAudit(tx, user, { workspaceId: workflow.workspaceId, action: 'workflow.published', targetType: 'workflow', targetId: id, data: { name: workflow.name, version } });
    });
    return detail(user.id, id);
  });

  app.get('/workflows/:id/versions/:version', auth, async (request) => {
    const { id, version } = parseInput(versionParams, request.params);
    await findWorkflow(request.user!.id, id);
    const found = await app.prisma.workflowVersion.findUnique({ where: { workflowId_version: { workflowId: id, version } } });
    if (!found) throw notFound('Version');
    return { version: found };
  });

  /** Puts an old version into the draft. It runs only after it is published again. */
  app.post('/workflows/:id/versions/:version/restore', auth, async (request) => {
    const { id, version } = parseInput(versionParams, request.params);
    await findWorkflow(request.user!.id, id, 'agents.write');
    const found = await app.prisma.workflowVersion.findUnique({ where: { workflowId_version: { workflowId: id, version } } });
    if (!found) throw notFound('Version');
    await app.prisma.workflow.update({ where: { id }, data: { draft: found.definition as Prisma.InputJsonValue, revision: { increment: 1 } } });
    return detail(request.user!.id, id);
  });

  /** Turns the schedule or the webhook on or off. Runs then use the access of the person who turned it on. */
  app.put('/workflows/:id/active', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const { active } = parseInput(z.object({ active: z.boolean() }), request.body);
    const user = request.user!;
    const workflow = await findWorkflow(user.id, id, 'agents.write');
    let nextRunAt: Date | null = null;
    if (active) {
      const version = await app.prisma.workflowVersion.findFirst({ where: { workflowId: id, version: workflow.publishedVersion ?? 0 } });
      if (!version) throw conflict('WORKFLOW_NOT_PUBLISHED', 'Publish this workflow first');
      const definition = workflowDefinitionSchema.parse(version.definition);
      const kind = triggerOf(definition)?.kind;
      if (kind === 'manual') throw conflict('WORKFLOW_MANUAL', 'The published version is started by hand. It has no schedule or webhook');
      if (kind === 'webhook' && !workflow.webhookSecretCiphertext) throw conflict('WEBHOOK_SECRET_MISSING', 'Create a secret for the webhook first');
      nextRunAt = nextRunOf(definition);
    }
    await app.prisma.$transaction(async (tx) => {
      await tx.workflow.update({ where: { id }, data: { active, nextRunAt, triggerError: null, ...(active ? { publishedById: user.id } : {}) } });
      await recordAudit(tx, user, { workspaceId: workflow.workspaceId, action: active ? 'workflow.turned_on' : 'workflow.turned_off', targetType: 'workflow', targetId: id, data: { name: workflow.name } });
    });
    return detail(user.id, id);
  });

  /* ---------- Runs ---------- */

  app.get('/workflows/:id/runs', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    await findWorkflow(request.user!.id, id);
    const runs = await app.prisma.agentRun.findMany({
      where: { workflowId: id, parentRunId: null },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { ...runSummaryInclude, workflowRun: { select: { version: true, trigger: true } } },
    });
    return { runs: runs.map(({ workflowRun, ...run }) => ({ ...shapeRun(run), version: workflowRun?.version ?? null, trigger: workflowRun?.trigger })) };
  });

  app.post('/workflows/:id/runs', auth, async (request, reply) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(runSchema, request.body ?? {});
    const user = request.user!;
    const workflow = await findWorkflow(user.id, id, 'tasks.create');
    let definition: WorkflowDefinition;
    if (body.draft) {
      definition = workflowDefinitionSchema.parse(workflow.draft);
      const problems = await problemsOf(workflow.workspaceId, user.id, definition);
      if (problems.length > 0) throw badRequest('WORKFLOW_INCOMPLETE', 'Fix the problems of this workflow first', { problems });
    } else {
      const version = await app.prisma.workflowVersion.findFirst({ where: { workflowId: id, version: workflow.publishedVersion ?? 0 } });
      if (!version) throw conflict('WORKFLOW_NOT_PUBLISHED', 'Publish this workflow first, or test the draft');
      definition = workflowDefinitionSchema.parse(version.definition);
    }
    const input = readWorkflowInput(definition, body.input);
    if ('problems' in input) throw badRequest('WORKFLOW_INPUT', input.problems.join(' '));
    const runId = await createWorkflowRun(app.prisma, workflow, {
      definition,
      version: body.draft ? null : workflow.publishedVersion,
      trigger: body.draft ? 'test' : 'manual',
      input: input.input,
      userId: user.id,
    });
    await enqueue(runId);
    return reply.code(201).send({ runId });
  });

  /** Runs failed steps again. Finished steps keep their results. Works for workflows and teams. */
  app.post('/runs/:id/retry', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const user = request.user!;
    const run = await requireRun(app, user.id, id, 'tasks.create');
    if (run.parentRunId || (run.kind !== 'workflow' && run.kind !== 'team')) throw conflict('NO_STEPS', 'Only a workflow or a team run has steps that can run again');
    if (!isTerminalRunStatus(run.status)) throw conflict('RUN_NOT_FINISHED', 'This run has not finished yet');
    if (await app.prisma.agentRun.count({ where: { parentRunId: id, status: { in: ['queued', 'running', 'awaiting_approval'] } } })) {
      throw conflict('STEPS_STILL_RUNNING', 'A step of this run has not stopped yet. Try again in a moment');
    }
    await app.prisma.$transaction(async (tx) => {
      // Only one of two clicks wins.
      const claimed = await tx.agentRun.updateMany({
        where: { id, status: run.status },
        data: { status: 'queued', error: null, finishedAt: null, cancelRequested: false },
      });
      if (claimed.count === 0) throw conflict('RUN_NOT_FINISHED', 'This run has been started again already');
      const reset =
        run.kind === 'workflow'
          ? (
              await Promise.all([
                tx.workflowStep.updateMany({
                  where: { runId: id, status: 'failed' },
                  data: { status: 'pending', attempt: 0, error: null, childRunId: null, branch: null, finishedAt: null },
                }),
                tx.workflowStep.updateMany({
                  where: { runId: id, status: 'skipped', error: 'cancelled' },
                  data: { status: 'pending', attempt: 0, error: null, childRunId: null, branch: null, finishedAt: null },
                }),
              ])
            ).reduce((sum, { count }) => sum + count, 0)
          : (
              await tx.planStep.updateMany({
                where: { plan: { runId: id }, status: { in: ['failed', 'skipped', 'running'] } },
                data: { status: 'pending', error: null, childRunId: null },
              })
            ).count;
      if (reset === 0) throw conflict('NO_FAILED_STEPS', 'No step of this run failed. Start it again instead');
      // Steps behind a failed one were skipped. The engine decides about them anew.
      if (run.kind === 'workflow') await tx.workflowStep.updateMany({ where: { runId: id, status: 'skipped' }, data: { status: 'pending', finishedAt: null } });
      await tx.task.update({ where: { id: run.taskId }, data: { status: 'queued' } });
      await tx.executionLog.create({ data: { runId: id, level: 'info', message: `${user.email} started ${reset} step(s) again.` } });
    });
    await enqueue(id);
    return { runId: id };
  });

  /* ---------- Webhooks ---------- */

  app.post('/workflows/:id/webhook-secret', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const workflow = await findWorkflow(request.user!.id, id, 'agents.write');
    const secret = `whsec_${randomBytes(32).toString('base64url')}`;
    const webhookSecretCiphertext = encryptSecret(secret, encryptionKey());
    await app.prisma.$transaction(async (tx) => {
      await tx.workflow.update({ where: { id }, data: { webhookSecretCiphertext } });
      await recordAudit(tx, request.user!, { workspaceId: workflow.workspaceId, action: 'workflow.webhook_secret', targetType: 'workflow', targetId: id, data: { name: workflow.name } });
    });
    return { secret };
  });

  await app.register(async (hooks) => {
    // The signature covers the exact bytes, so the body is read before it is parsed.
    hooks.removeAllContentTypeParsers();
    hooks.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 256 * 1024 }, (_request, body, done) => done(null, body));

    hooks.post('/hooks/workflows/:id', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
      const { id } = parseInput(idParamSchema, request.params);
      const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      const workflow = await app.prisma.workflow.findUnique({ where: { id } });
      const timestamp = String(request.headers['x-orchestai-timestamp'] ?? '');
      const signature = String(request.headers['x-orchestai-signature'] ?? '');
      const secret = workflow?.webhookSecretCiphertext && app.integrations.key ? decryptSecret(workflow.webhookSecretCiphertext, app.integrations.key) : randomBytes(32).toString('hex');
      const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')}`;
      const given = createHash('sha256').update(signature).digest();
      // One answer for every cause, so nobody can find out which workflows exist.
      if (!timingSafeEqual(given, createHash('sha256').update(expected).digest()) || !workflow) throw unauthorized('The signature is not valid');
      if (!(Math.abs(Date.now() - Number(timestamp) * 1000) <= WEBHOOK_WINDOW_MS)) throw unauthorized('The timestamp is more than 5 minutes off');
      if (!workflow.active) throw conflict('WORKFLOW_OFF', 'This webhook is turned off');
      let values: unknown;
      try {
        values = body.length > 0 ? JSON.parse(body.toString('utf8')) : {};
      } catch {
        throw badRequest('INVALID_JSON', 'The body is not valid JSON');
      }
      if (typeof values !== 'object' || values === null || Array.isArray(values)) throw badRequest('INVALID_JSON', 'The body must be a JSON object');

      const dedupeKey = `webhook:${id}:${signature}`;
      const before = () => app.prisma.workflowRun.findUnique({ where: { dedupeKey }, select: { runId: true } });
      const known = await before();
      if (known) return reply.code(200).send({ runId: known.runId, duplicate: true });
      let started: Awaited<ReturnType<typeof startPublished>>;
      try {
        started = await startPublished(app.prisma, workflow, 'webhook', values as Record<string, unknown>, dedupeKey);
      } catch (error) {
        // The same delivery arrived twice at the same moment.
        const same = await before();
        if (same) return reply.code(200).send({ runId: same.runId, duplicate: true });
        throw error;
      }
      if ('problem' in started) {
        if (started.cause === 'input') throw badRequest('WORKFLOW_INPUT', started.problem);
        await app.prisma.workflow.update({ where: { id }, data: { triggerError: started.problem } });
        throw conflict('WORKFLOW_NOT_READY', 'This workflow cannot start right now');
      }
      await enqueue(started.runId);
      return reply.code(202).send({ runId: started.runId });
    });
  });

  /* ---------- API keys for the "API" step ---------- */

  const keyFields = { id: true, name: true, host: true, header: true, hint: true, createdByEmail: true, createdAt: true } as const;

  app.get('/api-keys', auth, async (request) => {
    const workspace = await currentWorkspace(app, request);
    return { apiKeys: await app.prisma.apiKey.findMany({ where: { workspaceId: workspace.id }, orderBy: { name: 'asc' }, select: keyFields }) };
  });

  app.post('/api-keys', auth, async (request, reply) => {
    const { value, ...body } = parseInput(apiKeySchema, request.body);
    const workspace = await currentWorkspace(app, request, 'tools.manage');
    const apiKey = await app.prisma.apiKey.create({
      data: { ...body, workspaceId: workspace.id, valueCiphertext: encryptSecret(value, encryptionKey()), hint: secretLast4(value), createdByEmail: request.user!.email },
      select: keyFields,
    });
    await recordAudit(app.prisma, request.user!, { workspaceId: workspace.id, action: 'api_key.created', targetType: 'api_key', targetId: apiKey.id, data: { name: apiKey.name, host: apiKey.host } });
    return reply.code(201).send({ apiKey });
  });

  app.delete('/api-keys/:id', auth, async (request, reply) => {
    const { id } = parseInput(idParamSchema, request.params);
    const apiKey = await app.prisma.apiKey.findUnique({ where: { id } });
    if (!apiKey) throw notFound('API key');
    await requireWorkspace(app, request.user!.id, apiKey.workspaceId, 'tools.manage', 'API key');
    await app.prisma.apiKey.delete({ where: { id } });
    await recordAudit(app.prisma, request.user!, { workspaceId: apiKey.workspaceId, action: 'api_key.deleted', targetType: 'api_key', targetId: id, data: { name: apiKey.name, host: apiKey.host } });
    return reply.code(204).send();
  });
}
