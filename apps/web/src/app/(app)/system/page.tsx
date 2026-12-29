'use client';

import { useCallback, useEffect, useState } from 'react';
import { API_BASE, api, errorMessage } from '@/lib/api';
import { formatDate, relativeTime } from '@/lib/format';
import type { ServiceStatusDto, SystemServicesDto } from '@/lib/types';
import {
  Button,
  Card,
  CardHeader,
  ErrorBanner,
  JsonBlock,
  LoadingBlock,
  PageHeader,
} from '@/components/ui';
import { StatusBadge } from '@/components/StatusBadge';

export default function SystemPage() {
  const [services, setServices] = useState<ServiceStatusDto[] | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const response = await api<SystemServicesDto>('/system/services');
      setServices(response.services);
      setCheckedAt(response.checkedAt);
      setError(null);
    } catch (err) {
      if (!silent) setError(errorMessage(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(true), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const healthy = services?.every((service) => service.status === 'ok') ?? false;

  return (
    <div>
      <PageHeader
        title="System status"
        description="Health of PostgreSQL, RabbitMQ, the worker heartbeat and the LLM provider. Refreshes every 5 seconds."
        actions={
          <Button variant="secondary" loading={refreshing} onClick={() => void load()}>
            Refresh now
          </Button>
        }
      />

      {error && (
        <div className="mb-5">
          <ErrorBanner message={error} onRetry={() => void load()} />
        </div>
      )}

      {loading && !services ? (
        <LoadingBlock label="Checking services…" />
      ) : (
        <>
          <div className="mb-5 flex flex-wrap items-center gap-3 text-sm text-slate-500">
            <StatusBadge status={healthy ? 'ok' : 'degraded'} />
            <span>
              {healthy
                ? 'All core services report healthy.'
                : 'One or more services need attention. Details are listed below.'}
            </span>
            {checkedAt && <span className="text-xs">Last checked {formatDate(checkedAt)}</span>}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {(services ?? []).map((service) => (
              <Card key={service.name} className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold capitalize text-slate-900">{service.name}</h2>
                    <p className="mt-1 text-sm text-slate-600">{service.detail}</p>
                  </div>
                  <StatusBadge status={service.status} />
                </div>
                <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-500">
                  {typeof service.latencyMs === 'number' && <span>Latency: {service.latencyMs} ms</span>}
                  {typeof service.meta?.lastSeenAt === 'string' ? (
                    <span>Last heartbeat: {relativeTime(service.meta.lastSeenAt)}</span>
                  ) : null}
                </div>
                {service.meta && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-700">
                      Details
                    </summary>
                    <JsonBlock value={service.meta} className="mt-1 max-h-44" />
                  </details>
                )}
              </Card>
            ))}
          </div>

          <Card className="mt-6">
            <CardHeader title="Endpoints" description="Local development endpoints for this stack." />
            <dl className="grid grid-cols-1 gap-4 p-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-xs uppercase tracking-wide text-slate-500">Web app</dt>
                <dd className="mt-1 font-mono text-xs text-slate-700">http://127.0.0.1:3000</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-slate-500">API</dt>
                <dd className="mt-1 break-all font-mono text-xs text-slate-700">{API_BASE}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-slate-500">RabbitMQ management</dt>
                <dd className="mt-1">
                  <a
                    href="http://127.0.0.1:15672"
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-xs text-ocean-700 hover:text-ocean-800"
                  >
                    http://127.0.0.1:15672
                  </a>
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-slate-500">PostgreSQL</dt>
                <dd className="mt-1 font-mono text-xs text-slate-700">127.0.0.1:55432</dd>
              </div>
            </dl>
          </Card>
        </>
      )}
    </div>
  );
}
