'use client';

import { api } from '@/lib/api';
import { useAction, useResource } from '@/lib/useResource';
import { StatusBadge } from './StatusBadge';
import { Button, Card, CardHeader, ErrorBanner, Field, LoadingBlock, Select } from './ui';

interface GitHubStatus {
  appConfigured: boolean;
  appSlug: string;
  connected: boolean;
  needsReconnect: boolean;
  hasTokens: boolean;
  installationAccountLogin: string | null;
  selectedRepo: { repoId: string; repoFullName: string } | null;
}

export async function startGitHubSignIn(installationId?: string): Promise<void> {
  const { authorizeUrl } = await api<{ authorizeUrl: string }>('/github/oauth/start', {
    method: 'POST',
    body: installationId ? { installationId } : {},
  });
  window.location.href = authorizeUrl;
}

export function GitHubConnection() {
  const { data, error, reload } = useResource<{ status: GitHubStatus }>('/github/status');
  const action = useAction();
  const status = data?.status;
  return (
    <Card>
      <CardHeader
        title="GitHub"
        description="Lets agents read one repository that you choose. The GitHub tools cannot write."
        action={status && <StatusBadge status={status.connected && !status.needsReconnect ? 'ok' : 'not_configured'} />}
      />
      <div className="space-y-4 p-5 text-sm text-slate-600">
        {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
        {action.error && <ErrorBanner message={action.error} />}
        {!status && !error && <LoadingBlock />}
        {status && !status.appConfigured && (
          <p>
            Not available on this server yet. The server admin needs to register a GitHub App and set the{' '}
            <code className="font-mono text-xs">GITHUB_APP_*</code> variables.
          </p>
        )}
        {status?.appConfigured && (!status.connected || status.needsReconnect) && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>{status.needsReconnect ? 'The GitHub sign-in has expired.' : 'No GitHub account is connected.'}</p>
            <Button loading={action.busy} onClick={() => void action.run(() => startGitHubSignIn())}>
              {status.needsReconnect ? 'Reconnect GitHub' : 'Connect GitHub'}
            </Button>
          </div>
        )}
        {status?.connected && !status.needsReconnect && (
          <RepositoryPicker account={status.installationAccountLogin} onChange={reload} />
        )}
        {status?.hasTokens && (
          <Button
            variant="danger-outline"
            size="sm"
            loading={action.busy}
            onClick={() =>
              void action.run(async () => {
                await api('/github/connection', { method: 'DELETE' });
                await reload();
              })
            }
          >
            Disconnect GitHub
          </Button>
        )}
      </div>
    </Card>
  );
}

function RepositoryPicker({ account, onChange }: { account: string | null; onChange: () => Promise<void> }) {
  const { data, error, reload } = useResource<{
    repos: Array<{ id: string; fullName: string }>;
    selectedRepoId: string | null;
  }>('/github/repos');
  const action = useAction();
  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock label="Loading repositories…" />;
  return (
    <Field label={`Repository agents can read${account ? ` (${account})` : ''}`} htmlFor="github-repo" error={action.error}>
      <Select
        id="github-repo"
        value={data.selectedRepoId ?? ''}
        disabled={action.busy}
        onChange={(event) =>
          void action.run(async () => {
            const repoId = event.target.value;
            await api('/github/repos', repoId ? { method: 'POST', body: { repoId } } : { method: 'DELETE' });
            await Promise.all([reload(), onChange()]);
          })
        }
      >
        <option value="">None</option>
        {data.repos.map((repo) => (
          <option key={repo.id} value={repo.id}>
            {repo.fullName}
          </option>
        ))}
      </Select>
    </Field>
  );
}
