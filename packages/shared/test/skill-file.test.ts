import { describe, expect, it } from 'vitest';
import { formatSkillFile, parseSkillFile } from '../src/index.js';

const TOOLS = ['web_search', 'github_read_file'];
const file = (header: string, body = 'Do the work.') => `---\n${header}\n---\n\n${body}\n`;

describe('SKILL.md files', () => {
  it('reads back exactly what it writes', () => {
    const content = {
      description: 'Checks facts: use it for "numbers" and dates.',
      instructions: '# Steps\n\n1. Search twice.\n\n---\n\n2. Compare.',
      compatibility: 'Needs internet access',
      tools: ['web_search'],
      inputContract: 'A question.\nOne per task.',
      outputContract: 'yes',
    };
    expect(parseSkillFile(formatSkillFile('check-facts', 3, content), TOOLS)).toEqual({
      ok: true,
      name: 'check-facts',
      content,
      warnings: [],
    });
  });

  it('leaves out tools that do not exist here and points out files it does not import', () => {
    const parsed = parseSkillFile(
      file('name: pdf\ndescription: Fills forms.\nallowed-tools: Bash(git add:*) Read web_search', 'Run scripts/fill.py first.').replaceAll('\n', '\r\n'),
      TOOLS,
    );
    expect(parsed).toMatchObject({ ok: true, content: { tools: ['web_search'] } });
    const { warnings } = parsed as { warnings: string[] };
    expect(warnings[0]).toContain('Bash(git add:*), Read');
    expect(warnings[1]).toContain('scripts/fill.py');
  });

  it('explains what is wrong with a file', () => {
    const problems = (source: string) => (parseSkillFile(source, TOOLS) as { problems: string[] }).problems.join(' ');
    expect(problems('# No header')).toContain('---');
    expect(problems(file('name: [a\ndescription: x'))).toContain('YAML');
    expect(problems(file('name: a'))).toContain('description');
    expect(problems(file('name: Bad Name\ndescription: x'))).toContain('name: Use lowercase');
    expect(problems(file('name: a\ndescription: x', ''))).toContain('instructions');
    expect(problems(file('just text'))).toContain('file');
  });
});
