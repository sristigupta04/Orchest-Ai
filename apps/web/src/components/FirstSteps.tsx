import Link from 'next/link';
import type { DashboardStatsDto } from '@/lib/types';
import { Card, CardHeader } from './ui';

const STEPS: Array<[keyof DashboardStatsDto['setup'], string, string, string]> = [
  ['model', 'Connect an AI model', 'Cloudflare has a free daily allowance.', '/models'],
  ['task', 'Give an agent a task', 'The General Assistant is ready to use.', '/tasks/new'],
  ['agent', 'Make your own agent', 'With its own instructions, tools and skills.', '/agents'],
  ['document', 'Add a document', 'Agents search it and name the source.', '/knowledge'],
  ['workflow', 'Build a workflow', 'Start from one of 12 templates.', '/workflows'],
];

/** Goes away when everything is done. */
export function FirstSteps({ setup }: { setup: DashboardStatsDto['setup'] }) {
  const done = STEPS.filter(([key]) => setup[key]).length;
  if (done === STEPS.length) return null;
  return (
    <Card className="mb-6">
      <CardHeader title="First steps" description={`${done} of ${STEPS.length} done`} />
      <ol className="grid gap-x-6 p-5 sm:grid-cols-2 lg:grid-cols-3">
        {STEPS.map(([key, title, help, href]) => (
          <li key={key} className="flex gap-3 py-2">
            <span
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${setup[key] ? 'bg-emerald-700 text-white' : 'border border-slate-400'}`}
              aria-hidden="true"
            >
              {setup[key] && '✓'}
            </span>
            <span className="min-w-0 text-sm">
              {setup[key] ? (
                <span className="text-slate-600">
                  {title}
                  <span className="sr-only"> (done)</span>
                </span>
              ) : (
                <Link href={href} className="inline-block py-0.5 font-medium text-ocean-700 underline hover:text-ocean-800">
                  {title}
                </Link>
              )}
              <span className="block text-xs text-slate-500">{help}</span>
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
}
