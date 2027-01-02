'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import type { UserDto } from '@/lib/types';
import {
  Card,
  CardHeader,
  ErrorBanner,
  LoadingBlock,
  PageHeader,
} from '@/components/ui';
import { AiConnections } from '@/components/AiConnections';
import { Password } from '@/components/Password';
import { GitHubConnection } from '@/components/GitHubConnection';

export default function SettingsPage() {
  const [user, setUser] = useState<UserDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setUser((await api<{ user: UserDto }>('/auth/me')).user);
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
        description="Your account and the services connected to it. These belong to you, not to a workspace."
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
                  <dt className="text-xs uppercase tracking-wide text-slate-500">Platform role</dt>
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

          <Password />
          <AiConnections />
          <GitHubConnection />
        </div>
      )}
    </div>
  );
}
