import type { Metadata } from 'next';
import { LinkButton } from '@/components/LinkButton';

export const metadata: Metadata = { title: 'Page not found | OrchestAI' };

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-xl font-semibold text-slate-900">Page not found</h1>
      <p className="text-sm text-slate-600">The address is wrong, or the page no longer exists.</p>
      <LinkButton href="/dashboard">Go to the overview</LinkButton>
    </main>
  );
}
