'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import type { ProvidersResponse, UserDto } from '@/lib/types';
import {
  Card,
  CardHeader,
  ErrorBanner,
  LoadingBlock,
  PageHeader,
} from '@/components/ui';
import { StatusBadge } from '@/components/StatusBadge';

export default function SettingsPage() {
  const [user, setUser] = useState<UserDto | null>(null);
  const [providers, setProviders] = useState<ProvidersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [meResponse, providersResponse] = await Promise.all([
        api<{ user: UserDto }>('/auth/me'),
        api<ProvidersResponse>('/providers'),
      ]);
      setUser(meResponse.user);
      setProviders(providersResponse);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <PageHeader
        title="Settings"
        description="Account information and LLM provider configuration. Provider settings come from environment variables and are read-only here."
      />

      {error && (
        <div className="mb-5">
          <ErrorBanner message={error} onRetry={() => void load()} />
        </div>
      )}

      {loading && !user ? (
        <LoadingBlock label="Loading settings…" />
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader title="Account" description="The signed-in user for this session." />
            {user && (
              <dl className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <dt className="text-xs uppercase tracking-wide text-slate-500">Name</dt>
                  <dd className="mt-1 text-sm font-medium text-slate-800">{user.name}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-slate-500">Email</dt>
                  <dd className="mt-1 break-all text-sm font-medium text-slate-800">{user.email}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-slate-500">Role</dt>
                  <dd className="mt-1">
                    <span className="inline-flex rounded-full bg-ocean-50 px-2.5 py-0.5 text-xs font-medium capitalize text-ocean-700 ring-1 ring-inset ring-ocean-200">
                      {user.role}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-slate-500">Member since</dt>
                  <dd className="mt-1 text-sm font-medium text-slate-800">
                    {new Date(user.createdAt).toLocaleDateString()}
                  </dd>
                </div>
              </dl>
            )}
          </Card>

          <Card>
            <CardHeader
              title="LLM providers"
              description="OrchestAI uses a provider abstraction. Local development defaults to the mock provider and needs no credentials."
            />
            {providers && (
              <div className="space-y-4 p-5">
                <div className="rounded-lg border border-ocean-200 bg-ocean-50 px-3 py-2.5 text-sm text-ocean-900">
                  Active runtime provider from environment:{' '}
                  <span className="font-mono font-semibold">{providers.activeRuntimeProvider}</span>
                  <span className="block text-xs text-ocean-800">
                    Set <span className="font-mono">LLM_PROVIDER</span> in <span className="font-mono">.env</span> to
                    change the suggested runtime default. Each agent profile selects its own provider and model.
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {providers.providers.map((provider) => (
                    <div key={provider.name} className="rounded-xl border border-slate-200 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-slate-900">{provider.label}</p>
                        <StatusBadge status={provider.configured ? 'ok' : 'not_configured'} />
                      </div>
                      <dl className="mt-3 space-y-2 text-sm">
                        <div className="flex justify-between gap-3">
                          <dt className="text-slate-500">Provider key</dt>
                          <dd className="font-mono text-xs text-slate-800">{provider.name}</dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-slate-500">Base URL</dt>
                          <dd className="break-all text-right font-mono text-xs text-slate-800">
                            {provider.baseUrl ?? '— (local)'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-slate-500">Default model</dt>
                          <dd className="break-all text-right font-mono text-xs text-slate-800">
                            {provider.defaultModel ?? '— (set per agent)'}
                          </dd>
                        </div>
                        {provider.missing.length > 0 && (
                          <div className="flex justify-between gap-3">
                            <dt className="text-slate-500">Missing env</dt>
                            <dd className="text-right font-mono text-xs text-amber-700">
                              {provider.missing.join(', ')}
                            </dd>
                          </div>
                        )}
                      </dl>
                      <p className="mt-3 text-xs leading-relaxed text-slate-500">{provider.notes}</p>
                    </div>
                  ))}
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-600">
                  <p className="font-semibold text-slate-700">Environment variables for real providers</p>
                  <p className="mt-1">
                    <span className="font-mono">ANTHROPIC_API_KEY</span> enables the Anthropic-compatible provider.
                    <span className="font-mono"> ANTHROPIC_BASE_URL</span> points it to a gateway (default{' '}
                    <span className="font-mono">https://api.anthropic.com</span>).
                    <span className="font-mono"> ANTHROPIC_MODEL</span> is an optional default model.
                    <span className="font-mono"> TAVILY_API_KEY</span> enables the real web_search tool.
                  </p>
                  <p className="mt-1">
                    API keys are read from the environment only. They are never stored in the database or shown in the
                    UI.
                  </p>
                </div>
              </div>
            )}
          </Card>

          {providers && providers.settings.length > 0 && (
            <Card>
              <CardHeader
                title="Provider catalog"
                description="Provider records stored in PostgreSQL. Secrets are not stored here, only the environment variable name."
              />
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] text-left text-sm">
                  <thead className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Provider</th>
                      <th className="px-5 py-2.5 font-medium">Label</th>
                      <th className="px-5 py-2.5 font-medium">Base URL</th>
                      <th className="px-5 py-2.5 font-medium">Model</th>
                      <th className="px-5 py-2.5 font-medium">API key env</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {providers.settings.map((setting) => (
                      <tr key={setting.provider}>
                        <td className="px-5 py-3 font-mono text-xs font-medium text-slate-800">{setting.provider}</td>
                        <td className="px-5 py-3 text-slate-600">{setting.label}</td>
                        <td className="break-all px-5 py-3 font-mono text-xs text-slate-600">
                          {setting.baseUrl ?? '—'}
                        </td>
                        <td className="break-all px-5 py-3 font-mono text-xs text-slate-600">
                          {setting.model ?? '—'}
                        </td>
                        <td className="px-5 py-3 font-mono text-xs text-slate-600">{setting.apiKeyEnv ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
