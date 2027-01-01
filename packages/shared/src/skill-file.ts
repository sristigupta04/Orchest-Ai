import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { skillContentSchema, skillNameSchema, type SkillContent } from './skills.js';

export type ParsedSkillFile =
  | { ok: true; name: string; content: SkillContent; warnings: string[] }
  | { ok: false; problems: string[] };

const text = z.union([z.string(), z.number(), z.boolean()]).transform(String);
const frontmatterSchema = z.object({
  name: text,
  description: text,
  compatibility: text.optional(),
  'allowed-tools': z.union([z.string(), z.array(z.string())]).optional(),
  metadata: z.record(z.unknown()).optional().catch(undefined),
});

/** Files next to SKILL.md, such as scripts/run.py or references/guide.md. */
const BUNDLED_FILE = /\b(?:scripts|references|assets)\/[\w./-]+/g;

/**
 * Reads a SKILL.md file. Only its text is used: files next to it are not imported, and nothing in it is run.
 */
export function parseSkillFile(source: string, knownTools: readonly string[]): ParsedSkillFile {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(source.trimEnd());
  if (!match) return { ok: false, problems: ['The file must start with a block between two "---" lines.'] };
  let raw: unknown;
  try {
    raw = parse(match[1]!, { maxAliasCount: 10 });
  } catch (error) {
    return { ok: false, problems: [`The block at the top is not valid YAML: ${(error as Error).message.split('\n')[0]}`] };
  }
  const header = frontmatterSchema.safeParse(raw);
  if (!header.success) return { ok: false, problems: describe(header.error) };

  const { metadata = {}, 'allowed-tools': allowed = [] } = header.data;
  const field = (key: string) => (typeof metadata[key] === 'string' ? metadata[key] : '');
  const requested = Array.isArray(allowed) ? allowed : allowed.split(/[\s,]+(?![^(]*\))/);
  const requestedTools = [...new Set(requested.map((tool) => tool.trim()).filter(Boolean))];
  const unknown = requestedTools.filter((tool) => !knownTools.includes(tool));

  const name = skillNameSchema.safeParse(header.data.name);
  const content = skillContentSchema.safeParse({
    description: header.data.description,
    instructions: match[2] ?? '',
    compatibility: header.data.compatibility,
    tools: requestedTools.filter((tool) => knownTools.includes(tool)),
    inputContract: field('input-contract'),
    outputContract: field('output-contract'),
  });
  if (!name.success || !content.success) {
    return {
      ok: false,
      problems: [
        ...(name.success ? [] : name.error.issues.map((issue) => `name: ${issue.message}`)),
        ...(content.success ? [] : describe(content.error)),
      ],
    };
  }

  const warnings: string[] = [];
  if (unknown.length > 0) {
    warnings.push(`These tools do not exist here and were left out: ${unknown.slice(0, 10).join(', ')}.`);
  }
  const files = [...new Set(content.data.instructions.match(BUNDLED_FILE) ?? [])];
  if (files.length > 0) {
    warnings.push(
      `The instructions mention files that are not imported: ${files.slice(0, 5).join(', ')}. Agents cannot open files or run scripts, so change these parts.`,
    );
  }
  return { ok: true, name: name.data, content: content.data, warnings };
}

export function formatSkillFile(name: string, version: number, content: SkillContent): string {
  const header = {
    name,
    description: content.description,
    ...(content.compatibility ? { compatibility: content.compatibility } : {}),
    ...(content.tools.length > 0 ? { 'allowed-tools': content.tools.join(' ') } : {}),
    metadata: {
      version: String(version),
      ...(content.inputContract ? { 'input-contract': content.inputContract } : {}),
      ...(content.outputContract ? { 'output-contract': content.outputContract } : {}),
    },
  };
  return `---\n${stringify(header)}---\n\n${content.instructions}\n`;
}

function describe(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || 'file'}: ${issue.message}`);
}
