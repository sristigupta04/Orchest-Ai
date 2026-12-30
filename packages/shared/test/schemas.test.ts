import { describe, expect, it } from 'vitest';
import {
  approvalDecisionSchema,
  approvalListQuerySchema,
  createAgentSchema,
  createProjectSchema,
  createTaskSchema,
  loginSchema,
  registerSchema,
  runListQuerySchema,
  updateAgentSchema,
  updateProjectSchema,
  updateToolSchema,
} from '../src/index.js';

describe('validation schemas', () => {
  it('validates registration and normalizes email', () => {
    const ok = registerSchema.parse({ name: 'Ada Lovelace', email: '  ADA@Example.com ', password: 'password123' });
    expect(ok.email).toBe('ada@example.com');
    expect(registerSchema.safeParse({ name: 'A', email: 'bad', password: 'short' }).success).toBe(false);
  });

  it('requires a password for login', () => {
    expect(loginSchema.safeParse({ email: 'a@b.co', password: '' }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
  });

  it('validates projects and rejects unknown config keys', () => {
    expect(createProjectSchema.parse({ name: ' Research ' }).name).toBe('Research');
    expect(createProjectSchema.safeParse({ name: '' }).success).toBe(false);
    expect(
      createProjectSchema.safeParse({ name: 'X', config: { defaultAgentId: 'agent-1', maxAttempts: 9 } }).success,
    ).toBe(false);
    expect(createProjectSchema.safeParse({ name: 'X', config: { unknownKey: true } }).success).toBe(false);
    expect(updateProjectSchema.safeParse({}).success).toBe(false);
    expect(updateProjectSchema.safeParse({ description: 'New' }).success).toBe(true);
  });

  it('validates agent profiles', () => {
    const agent = createAgentSchema.parse({
      name: 'Researcher',
      systemPrompt: 'Be helpful.',
      provider: 'mock',
      model: 'mock-orchestrator',
    });
    expect(agent.tools).toEqual([]);
    expect(agent.enabled).toBe(true);

    expect(
      createAgentSchema.safeParse({
        name: 'Researcher',
        systemPrompt: 'Be helpful.',
        provider: 'openai',
        model: 'gpt-x',
      }).success,
    ).toBe(true);
    expect(
      createAgentSchema.safeParse({
        name: 'Researcher',
        systemPrompt: 'Be helpful.',
        provider: 'bogus',
        model: 'gpt-x',
      }).success,
    ).toBe(false);
    expect(
      createAgentSchema.safeParse({
        name: 'Researcher',
        systemPrompt: 'Be helpful.',
        provider: 'anthropic',
        model: 'model-name',
        temperature: 3,
      }).success,
    ).toBe(false);
    expect(updateAgentSchema.safeParse({}).success).toBe(false);
  });

  it('validates task creation', () => {
    const task = createTaskSchema.parse({
      projectId: 'p1',
      title: 'Do it',
      description: 'Instructions',
      input: { topic: 'ai' },
    });
    expect(task.input).toEqual({ topic: 'ai' });
    expect(createTaskSchema.safeParse({ projectId: 'p1', title: '', description: 'x' }).success).toBe(false);
    expect(createTaskSchema.safeParse({ projectId: 'p1', title: 't', description: 'd', input: 'text' }).success).toBe(
      false,
    );
  });

  it('validates approval and tool update inputs', () => {
    expect(approvalDecisionSchema.parse({}).note).toBe('');
    expect(approvalListQuerySchema.parse({}).status).toBe('pending');
    expect(approvalListQuerySchema.safeParse({ status: 'bogus' }).success).toBe(false);
    expect(runListQuerySchema.parse({ status: 'rejected' }).status).toBe('rejected');
    expect(updateToolSchema.safeParse({}).success).toBe(false);
    expect(updateToolSchema.safeParse({ requiresApproval: true }).success).toBe(true);
  });
});
