'use client';

import { useEffect, useRef, useState } from 'react';
import { api, setWorkspaceId } from '@/lib/api';
import { useAction } from '@/lib/useResource';
import { LinkButton } from '@/components/LinkButton';
import { Card, ErrorBanner, LoadingBlock, PageHeader } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';

interface Result {
  kind: 'mcp' | 'plugin';
  name: string;
  connected: boolean;
  error: string | null;
  workspaceId: string;
}

/** Other services send people back to this page after a sign-in. */
export default function IntegrationCallbackPage() {
  const started = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const { error, run } = useAction();
  const { reload } = useWorkspace();

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const query = new URLSearchParams(window.location.search);
    const state = query.get('state');
    const code = query.get('code');
    // The code works once. It should not stay in the browser history.
    window.history.replaceState(null, '', window.location.pathname);
    if (query.get('error')) setProblem('Access was not granted at the other service.');
    else if (!state || !code) setProblem('The other service sent no sign-in code. Start again.');
    else {
      void run(async () => {
        const answer = await api<Result>('/integrations/callback', { method: 'POST', body: { state, code } });
        setWorkspaceId(answer.workspaceId);
        setResult(answer);
      }).then((ok) => (ok ? reload() : undefined));
    }
  }, [run, reload]);

  const message = problem ?? error ?? (result && !result.connected ? `${result.name} accepted the sign-in, but the connection failed: ${result.error}` : null);
  return (
    <div className="max-w-xl">
      <PageHeader title="Connecting" />
      <Card className="space-y-4 p-5 text-sm text-slate-700">
        {!message && !result && <LoadingBlock label="Finishing the sign-in…" />}
        {message && <ErrorBanner message={message} />}
        {result?.connected && <p role="status">{result.name} is connected.</p>}
        {(message || result) && (
          <LinkButton href={result?.kind === 'plugin' ? '/integrations' : '/mcp'} variant="secondary">
            Back
          </LinkButton>
        )}
      </Card>
    </div>
  );
}
