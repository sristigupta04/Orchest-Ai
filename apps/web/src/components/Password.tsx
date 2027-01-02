'use client';

import { useState, type FormEvent } from 'react';
import { api, setSession } from '@/lib/api';
import { useAction } from '@/lib/useResource';
import type { AuthResponse } from '@/lib/types';
import { Button, Card, CardHeader, ErrorBanner, Field, Input } from './ui';

export function Password() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [message, setMessage] = useState('');
  const change = useAction();
  const end = useAction();

  /** Both actions end all sessions, so this browser gets a new one. */
  const renew = async (path: string, body?: object) => {
    const response = await api<AuthResponse>(path, { method: 'POST', body });
    setSession(response.token, response.user);
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setMessage('');
    void change
      .run(() => renew('/auth/password', { currentPassword: current, newPassword: next }))
      .then((done) => {
        if (!done) return;
        setCurrent('');
        setNext('');
        setMessage('Password changed. Other devices were signed out.');
      });
  };

  return (
    <Card>
      <CardHeader title="Password and sessions" description="A new password signs out all your other devices." />
      <form onSubmit={onSubmit} className="space-y-4 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Current password" htmlFor="current-password">
            <Input id="current-password" type="password" autoComplete="current-password" required value={current} onChange={(event) => setCurrent(event.target.value)} />
          </Field>
          <Field label="New password" htmlFor="new-password" hint="At least 8 characters.">
            <Input id="new-password" type="password" autoComplete="new-password" required minLength={8} value={next} onChange={(event) => setNext(event.target.value)} />
          </Field>
        </div>
        {(change.error ?? end.error) && <ErrorBanner message={(change.error ?? end.error)!} />}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" loading={change.busy}>
            Change password
          </Button>
          <Button
            variant="secondary"
            loading={end.busy}
            onClick={() => {
              setMessage('');
              void end.run(() => renew('/auth/end-other-sessions')).then((done) => done && setMessage('Other devices were signed out.'));
            }}
          >
            Sign out other devices
          </Button>
          <span role="status" className="text-sm text-emerald-700">
            {message}
          </span>
        </div>
      </form>
    </Card>
  );
}
