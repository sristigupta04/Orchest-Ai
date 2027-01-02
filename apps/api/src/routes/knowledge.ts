import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { KnowledgeDocument, Memory, Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  addDocumentSchema,
  createMemorySchema,
  idParamSchema,
  MEMORY_MAX_PER_SCOPE,
  MEMORY_SCOPES,
  searchKnowledgeSchema,
  updateDocumentSchema,
  updateMemorySchema,
  type WorkspacePermission,
} from '@orchestai/shared';
import {
  extractText,
  MAX_DOCUMENT_BYTES,
  openAddress,
  assertPageStatus,
  searchKnowledge,
  splitText,
  UnreadableDocumentError,
  type SafeFetch,
} from '@orchestai/shared/node';
import type { SessionUser } from '../auth/token.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { parseInput } from '../lib/parse.js';
import { currentWorkspace, recordAudit, requireProject, requireWorkspace, visibleAgents } from '../services/access.js';

const MAX_DOCUMENTS = 500;
const MAX_CHUNKS = 5000;
const memoryQuery = z.object({ scope: z.enum(MEMORY_SCOPES).optional(), status: z.enum(['active', 'proposed']).optional() });

/** Notes change what agents do, so the wider the group, the more a person must be allowed to do. */
const MEMORY_PERMISSION: Record<string, WorkspacePermission> = {
  user: 'workspace.read',
  project: 'projects.write',
  agent: 'agents.write',
  workspace: 'workspace.manage',
};

export async function knowledgeRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: app.authenticate };

  /* ---------- Memory ---------- */

  const memoryInclude = { project: { select: { name: true } }, agent: { select: { name: true } } } as const;
  /** Notes about a person are seen only by that person. */
  const visibleMemories = (workspaceId: string, userId: string): Prisma.MemoryWhereInput => ({
    workspaceId,
    OR: [{ scope: { not: 'user' } }, { userId }],
  });

  async function findMemory(user: SessionUser, id: string): Promise<Memory> {
    const memory = await app.prisma.memory.findUnique({ where: { id } });
    if (!memory || (memory.scope === 'user' && memory.userId !== user.id)) throw notFound('Note');
    await requireWorkspace(app, user.id, memory.workspaceId, MEMORY_PERMISSION[memory.scope]!, 'Note');
    return memory;
  }

  /** The text of a private note stays out of the audit trail. */
  async function auditMemory(user: SessionUser, memory: Memory, action: string) {
    if (memory.scope === 'user') return;
    await recordAudit(app.prisma, user, {
      workspaceId: memory.workspaceId,
      action: `memory.${action}`,
      targetType: 'memory',
      targetId: memory.id,
      data: { scope: memory.scope, content: memory.content },
    });
  }

  app.get('/memories', auth, async (request) => {
    const query = parseInput(memoryQuery, request.query);
    const workspace = await currentWorkspace(app, request);
    const memories = await app.prisma.memory.findMany({
      where: { ...visibleMemories(workspace.id, request.user!.id), ...query },
      include: memoryInclude,
      orderBy: [{ status: 'desc' }, { updatedAt: 'desc' }],
      take: 500,
    });
    return { memories };
  });

  app.post('/memories', auth, async (request, reply) => {
    const body = parseInput(createMemorySchema, request.body);
    const user = request.user!;
    const workspace = await currentWorkspace(app, request, MEMORY_PERMISSION[body.scope]);
    const target = { userId: null as string | null, projectId: null as string | null, agentId: null as string | null };
    if (body.scope === 'user') target.userId = user.id;
    if (body.scope === 'project') {
      const project = await requireProject(app, user.id, body.projectId!);
      if (project.workspaceId !== workspace.id) throw notFound('Project');
      target.projectId = project.id;
    }
    if (body.scope === 'agent') {
      const agent = await app.prisma.agentProfile.findFirst({ where: { id: body.agentId, ...visibleAgents(workspace.id) } });
      if (!agent) throw notFound('Agent');
      target.agentId = agent.id;
    }
    const count = await app.prisma.memory.count({ where: { workspaceId: workspace.id, scope: body.scope, ...target } });
    if (count >= MEMORY_MAX_PER_SCOPE) {
      throw conflict('MEMORY_FULL', `There are already ${MEMORY_MAX_PER_SCOPE} notes here. Delete some that are no longer needed.`);
    }
    const memory = await app.prisma.memory.create({
      data: {
        workspaceId: workspace.id,
        scope: body.scope,
        ...target,
        content: body.content,
        expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
        createdByEmail: user.email,
      },
      include: memoryInclude,
    });
    await auditMemory(user, memory, 'created');
    return reply.code(201).send({ memory });
  });

  app.patch('/memories/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(updateMemorySchema, request.body);
    await findMemory(request.user!, id);
    const memory = await app.prisma.memory.update({
      where: { id },
      data: {
        content: body.content,
        ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt ? new Date(body.expiresAt) : null } : {}),
        ...(body.accept ? { status: 'active' } : {}),
      },
      include: memoryInclude,
    });
    await auditMemory(request.user!, memory, body.accept ? 'accepted' : 'changed');
    return { memory };
  });

  app.delete('/memories/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const memory = await findMemory(request.user!, id);
    await app.prisma.memory.delete({ where: { id } });
    await auditMemory(request.user!, memory, 'deleted');
    return { deleted: true, id };
  });

  /* ---------- Documents ---------- */

  const documentInclude = { project: { select: { name: true } } } as const;
  const shape = ({ sha256: _sha256, ...document }: KnowledgeDocument & { project: { name: string } | null }) => document;

  async function findDocument(user: SessionUser, id: string, permission: WorkspacePermission) {
    const document = await app.prisma.knowledgeDocument.findUnique({ where: { id }, include: documentInclude });
    if (!document) throw notFound('Document');
    await requireWorkspace(app, user.id, document.workspaceId, permission, 'Document');
    return document;
  }

  async function checkProject(user: SessionUser, workspaceId: string, projectId: string | null | undefined) {
    if (!projectId) return;
    const project = await requireProject(app, user.id, projectId);
    if (project.workspaceId !== workspaceId) throw notFound('Project');
  }

  app.get('/knowledge/documents', auth, async (request) => {
    const workspace = await currentWorkspace(app, request);
    const documents = await app.prisma.knowledgeDocument.findMany({
      where: { workspaceId: workspace.id },
      include: documentInclude,
      orderBy: { createdAt: 'desc' },
      take: MAX_DOCUMENTS,
    });
    return { documents: documents.map(shape), limit: MAX_DOCUMENTS };
  });

  app.post('/knowledge/documents', { ...auth, bodyLimit: 12_500_000 }, async (request, reply) => {
    const body = parseInput(addDocumentSchema, request.body);
    const user = request.user!;
    const workspace = await currentWorkspace(app, request, 'projects.write');
    await checkProject(user, workspace.id, body.projectId);
    if ((await app.prisma.knowledgeDocument.count({ where: { workspaceId: workspace.id } })) >= MAX_DOCUMENTS) {
      throw conflict('KNOWLEDGE_FULL', `A workspace can hold ${MAX_DOCUMENTS} documents. Delete some first.`);
    }

    let data: Buffer;
    let mimeType = 'text/markdown';
    let url: string | null = null;
    if (body.url) {
      const rules = await app.prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id } });
      const opened = await openAddress(
        body.url,
        { allowedDomains: rules.webAllowedDomains, blockedDomains: rules.webBlockedDomains, trustedText: '', seenText: '' },
        { signal: AbortSignal.timeout(20000), fetchImpl: app.integrations.fetchImpl as unknown as SafeFetch | undefined },
      );
      assertPageStatus(opened.response.status);
      url = opened.url;
      data = Buffer.from(await opened.response.arrayBuffer());
      mimeType = opened.response.headers.get('content-type') ?? 'text/html';
    } else if (body.file) {
      data = Buffer.from(body.file.base64, 'base64');
      mimeType = body.file.mimeType;
    } else {
      data = Buffer.from(body.text!);
    }
    if (data.length > MAX_DOCUMENT_BYTES) throw badRequest('DOCUMENT_TOO_LARGE', `Documents can have up to ${MAX_DOCUMENT_BYTES / 1_000_000} MB.`);

    const sha256 = createHash('sha256').update(data).digest('hex');
    const projectId = body.projectId ?? null;
    const same = await app.prisma.knowledgeDocument.findFirst({ where: { workspaceId: workspace.id, projectId, sha256 } });
    if (same) throw conflict('DOCUMENT_EXISTS', `This content is already stored as "${same.name}".`);

    const content = await extractText(data, mimeType, { name: body.name, ...(url ? { url } : {}) }).catch((error: unknown) => {
      throw error instanceof UnreadableDocumentError ? badRequest('DOCUMENT_UNREADABLE', error.message) : error;
    });
    // PostgreSQL cannot store null characters.
    const chunks = splitText(content.text.replaceAll('\0', ''));
    if (chunks.length > MAX_CHUNKS) throw badRequest('DOCUMENT_TOO_LARGE', 'This document has too much text. Split it into parts.');

    const name = body.name ?? content.title?.slice(0, 200) ?? url!;
    const document = await app.prisma.$transaction(async (tx) => {
      const created = await tx.knowledgeDocument.create({
        data: {
          workspaceId: workspace.id,
          projectId,
          name,
          url,
          mimeType: mimeType.slice(0, 200),
          size: data.length,
          sha256,
          tags: [...new Set(body.tags)],
          chunkCount: chunks.length,
          createdById: user.id,
          createdByEmail: user.email,
        },
        include: documentInclude,
      });
      await tx.knowledgeChunk.createMany({ data: chunks.map((chunk, position) => ({ ...chunk, position, documentId: created.id })) });
      await recordAudit(tx, user, { workspaceId: workspace.id, action: 'document.added', targetType: 'document', targetId: created.id, data: { name, url } });
      return created;
    }, { timeout: 30000 });
    // Search by words works already. If the queue is down, the worker finds the document later.
    await app.publisher.publish({ runId: document.id, kind: 'index', attempt: 0 }).catch((error: unknown) => {
      app.appLog.warn('Could not queue the indexing of a document', { documentId: document.id, error: String(error) });
    });
    return reply.code(201).send({ document: shape(document) });
  });

  app.get('/knowledge/documents/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const document = await findDocument(request.user!, id, 'workspace.read');
    const passages = await app.prisma.knowledgeChunk.findMany({
      where: { documentId: id },
      orderBy: { position: 'asc' },
      select: { id: true, heading: true, page: true, text: true },
      take: 200,
    });
    return { document: shape(document), passages };
  });

  app.patch('/knowledge/documents/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const body = parseInput(updateDocumentSchema, request.body);
    const document = await findDocument(request.user!, id, 'projects.write');
    await checkProject(request.user!, document.workspaceId, body.projectId);
    const updated = await app.prisma.knowledgeDocument.update({ where: { id }, data: body, include: documentInclude });
    await recordAudit(app.prisma, request.user!, {
      workspaceId: document.workspaceId,
      action: 'document.changed',
      targetType: 'document',
      targetId: id,
      data: { name: updated.name, ...body },
    });
    return { document: shape(updated) };
  });

  app.delete('/knowledge/documents/:id', auth, async (request) => {
    const { id } = parseInput(idParamSchema, request.params);
    const user = request.user!;
    const document = await findDocument(user, id, 'projects.write');
    const { role } = await requireWorkspace(app, user.id, document.workspaceId, 'projects.write');
    if (document.createdById !== user.id && role === 'member') throw forbidden('Members can delete only documents that they added');
    await app.prisma.knowledgeDocument.delete({ where: { id } });
    await recordAudit(app.prisma, user, {
      workspaceId: document.workspaceId,
      action: 'document.deleted',
      targetType: 'document',
      targetId: id,
      data: { name: document.name },
    });
    return { deleted: true, id };
  });

  /** The same search that agents use. */
  app.post('/knowledge/search', auth, async (request) => {
    const body = parseInput(searchKnowledgeSchema, request.body);
    const workspace = await currentWorkspace(app, request);
    await checkProject(request.user!, workspace.id, body.projectId);
    return searchKnowledge(app.integrations, { workspaceId: workspace.id, userId: request.user!.id }, body);
  });
}
