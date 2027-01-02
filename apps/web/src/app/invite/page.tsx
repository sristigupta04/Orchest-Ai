'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, getToken, setWorkspaceId } from '@/lib/api';
import { useAction } from '@/lib/useResource';
import type { WorkspaceDto } from '@/lib/types';
import { Button, Card, ErrorBanner } from '@/components/ui';
import { LinkButton } from '@/components/LinkButton';

const KEY = 'orchestai.invite';

export default function InvitePage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    // The token is in the part after "#", which browsers never send to a server.
    const value = window.location.hash.slice(1) || window.sessionStorage.getItem(KEY) || '';
    if (value && !getToken()) {
      window.sessionStorage.setItem(KEY, value);
      router.replace('/login');
      return;
    }
    window.sessionStorage.removeItem(KEY);
    setToken(value);
  }, [router]);

  if (token === null) return null;
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <Card className="w-full max-w-md space-y-4 p-6">
        <h1 className="text-lg font-semibold text-slate-900">Workspace invitation</h1>
        <p className="text-sm text-slate-600">
          {token
            ? 'Accept to join the workspace. You must be signed in with the email address that was invited.'
            : 'This link has no invitation code. Ask the person who invited you for a new link.'}
        </p>
        {error && <ErrorBanner message={error} />}
        <div className="flex gap-2">
          {token && (
            <Button
              loading={busy}
              onClick={() =>
                void run(async () => {
                  const response = await api<{ workspace: WorkspaceDto }>('/invitations/accept', {
                    method: 'POST',
                    body: { token },
                  });
                  setWorkspaceId(response.workspace.id);
                  router.replace('/dashboard');
                })
              }
            >
              Accept invitation
            </Button>
          )}
          <LinkButton href="/dashboard" variant="secondary">
            Go to the overview
          </LinkButton>
        </div>
      </Card>
    </main>
  );
}
