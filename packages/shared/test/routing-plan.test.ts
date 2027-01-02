import { describe, expect, it } from 'vitest';
import { classifyTask, parseTeamPlan, preferHealthy, routeCandidates } from '../src/index.js';

describe('model routing', () => {
  it('classifies tasks by their words and falls back to general', () => {
    expect(classifyTask('Fix the bug in this TypeScript function')).toBe('coding');
    expect(classifyTask('Research competitors and list sources')).toBe('research');
    expect(classifyTask('Draft a newsletter')).toBe('writing');
    expect(classifyTask('Say hello')).toBe('general');
  });

  it('uses the agent model first, then its fallbacks', () => {
    const list = routeCandidates({
      agent: { provider: 'openai', model: 'a', fallbacks: [{ provider: 'gemini', model: 'b' }] },
      routes: [{ taskClass: 'general', position: 0, provider: 'openrouter', model: 'c' }],
      taskClass: 'general',
    });
    expect(list.map((item) => item.model)).toEqual(['a', 'b']);
  });

  it('uses workspace routes for automatic agents and never invents a model', () => {
    const agent = { provider: 'auto', model: '', fallbacks: [] };
    const routes = [
      { taskClass: 'general', position: 0, provider: 'openai' as const, model: 'g' },
      { taskClass: 'coding', position: 1, provider: 'gemini' as const, model: 'c2' },
      { taskClass: 'coding', position: 0, provider: 'anthropic' as const, model: 'c1' },
    ];
    expect(routeCandidates({ agent, routes, taskClass: 'coding' }).map((item) => item.model)).toEqual(['c1', 'c2']);
    expect(routeCandidates({ agent, routes, taskClass: 'writing' }).map((item) => item.model)).toEqual(['g']);
    expect(routeCandidates({ agent, routes: [], taskClass: 'coding' })).toEqual([]);
  });

  it('tries failing providers last but keeps them', () => {
    const list = preferHealthy(
      [
        { provider: 'openai', model: 'a', reason: 'x' },
        { provider: 'gemini', model: 'b', reason: 'y' },
      ],
      new Set(['openai']),
    );
    expect(list.map((item) => item.provider)).toEqual(['gemini', 'openai']);
  });
});

describe('team plans', () => {
  const step = (key: string, dependsOn: string[] = [], agent = 'A') => ({ key, title: key, instructions: 'do', agent, dependsOn });
  const parse = (steps: object[]) => parseTeamPlan('```json\n' + JSON.stringify({ objective: 'o', steps }) + '\n```', ['A']);

  it('reads a valid plan inside a code fence', () => {
    expect(parse([step('one'), step('two', ['one'])])).toHaveProperty('plan');
  });

  it.each([
    ['a circle', [step('a', ['b']), step('b', ['a'])], /circle/],
    ['an unknown agent', [step('a', [], 'Nobody')], /unknown agent/],
    ['an unknown dependency', [step('a', ['x'])], /unknown step/],
    ['a repeated key', [step('a'), step('a')], /unique/],
    ['too many steps', Array.from({ length: 9 }, (_, i) => step(`s${i}`)), /steps/],
  ])('rejects %s', (_name, steps, message) => {
    const result = parse(steps);
    expect('problems' in result && result.problems.join(' ')).toMatch(message);
  });

  it('rejects text that is not JSON', () => {
    expect(parseTeamPlan('Sure! Here is my plan.', ['A'])).toHaveProperty('problems');
  });
});
