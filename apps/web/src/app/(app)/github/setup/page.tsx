'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useAction } from '@/lib/useResource';
import { startGitHubSignIn } from '@/components/GitHubConnection';
import { Button, Card, ErrorBanner, LoadingBlock, PageHeader } from '@/components/ui';
import { LinkButton } from '@/components/LinkButton';

interface Installation {
  id: string;
  accountLogin: string;
}

const REASONS: Record<string, string> = {
  state_invalid: 'The sign-in took too long or was already used. Start again.',
  access_denied: 'GitHub access was not granted.',
  token_exchange_failed: 'GitHub did not accept the sign-in. Start again.',
};

/** GitHub sends people here after signing in and after installing the app. */
export default function GitHubSetupPage() {
  const router = useRouter();
  const started = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [installations, setInstallations] = useState<Installation[] | null>(null);
  const [appSlug, setAppSlug] = useState('');
  const { busy, error, run } = useAction();

  const choose = useCallback(
    (installationId: string) =>
      run(async () => {
        await api('/github/setup', { method: 'POST', body: { installationId } });
        router.replace('/settings');
      }),
    [router, run],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const query = new URLSearchParams(window.location.search);
    const installationId = query.get('installation_id');
    if (query.get('github') === 'error') {
      setProblem(REASONS[query.get('reason') ?? ''] ?? 'GitHub sign-in failed. Start again.');
    } else if (installationId && query.get('github') === 'connected') {
      void choose(installationId);
    } else if (installationId) {
      void run(() => startGitHubSignIn(installationId));
    } else {
      void run(async () => {
        const [{ status }, found] = await Promise.all([
          api<{ status: { appSlug: string } }>('/github/status'),
          api<{ installations: Installation[] }>('/github/installations'),
        ]);
        setAppSlug(status.appSlug);
        if (found.installations.length === 1) await choose(found.installations[0].id);
        else setInstallations(found.installations);
      });
    }
  }, [choose, run]);

  return (
    <div className="max-w-xl">
      <PageHeader title="Connect GitHub" />
      <Card className="space-y-4 p-5 text-sm text-slate-600">
        {(problem ?? error) && <ErrorBanner message={(problem ?? error)!} />}
        {busy && !installations && <LoadingBlock label="Finishing the GitHub connection…" />}
        {installations?.length === 0 && (
          <>
            <p>You are signed in to GitHub. Now install the app on the account that owns your repository.</p>
            <a
              href={`https://github.com/apps/${encodeURIComponent(appSlug)}/installations/new`}
              className="inline-block font-medium text-ocean-700 hover:text-ocean-800"
            >
              Install the GitHub App
            </a>
          </>
        )}
        {installations && installations.length > 0 && (
          <>
            <p>Choose the GitHub account to use.</p>
            <div className="flex flex-wrap gap-2">
              {installations.map((item) => (
                <Button key={item.id} variant="secondary" loading={busy} onClick={() => void choose(item.id)}>
                  {item.accountLogin}
                </Button>
              ))}
            </div>
          </>
        )}
        {(problem ?? error) && (
          <LinkButton href="/settings" variant="secondary">
            Back to settings
          </LinkButton>
        )}
      </Card>
    </div>
  );
}
