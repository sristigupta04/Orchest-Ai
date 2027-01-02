'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { loginSchema, registerSchema } from '@orchestai/shared/client';
import { api, errorMessage, getToken, setSession } from '@/lib/api';
import type { AuthResponse } from '@/lib/types';
import { Button, cx, Field, Input } from '@/components/ui';

/** An invitation opened before signing in continues after it. */
function nextPage(): string {
  return window.sessionStorage.getItem('orchestai.invite') ? '/invite' : '/dashboard';
}

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<{ firstAccount: boolean; openSignUp: boolean; demoAccount: boolean } | null>(null);
  const [invite, setInvite] = useState<string | null>(null);
  const canRegister = !options || options.openSignUp || invite !== null;

  useEffect(() => {
    if (getToken()) router.replace(nextPage());
    setInvite(window.sessionStorage.getItem('orchestai.invite'));
    void api<NonNullable<typeof options>>('/auth/options', { auth: false }).then(
      (result) => {
        setOptions(result);
        if (result.firstAccount) setMode('register');
        else if (result.demoAccount) setEmail((current) => current || 'demo@orchestai.local');
      },
      (err) => setError(errorMessage(err)),
    );
  }, [router]);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    const schema = mode === 'login' ? loginSchema : registerSchema;
    const parsed = schema.safeParse(mode === 'login' ? { email, password } : { name, email, password });
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.join('.') || 'form';
        if (!errors[key]) errors[key] = issue.message;
      }
      setFieldErrors(errors);
      return;
    }
    setLoading(true);
    try {
      const response = await api<AuthResponse>(mode === 'login' ? '/auth/login' : '/auth/register', {
        method: 'POST',
        body: mode === 'register' && invite ? { ...parsed.data, inviteToken: invite } : parsed.data,
        auth: false,
      });
      setSession(response.token, response.user);
      router.replace(nextPage());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="grid w-full max-w-4xl grid-cols-1 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-card lg:grid-cols-2">
        <div className="hidden flex-col justify-between bg-gradient-to-br from-ocean-600 via-ocean-700 to-ocean-900 p-10 text-white lg:flex">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 text-sm font-bold">
                O
              </span>
              <span className="text-lg font-semibold tracking-tight">OrchestAI</span>
            </div>
            <p className="mt-10 text-2xl font-semibold leading-snug">AI agents that work for you, and ask before they act.</p>
            <p className="mt-3 text-sm leading-relaxed text-ocean-100">
              Give agents a task, follow every step, and decide about the actions that matter.
            </p>
          </div>
          <ul className="space-y-2 text-sm text-ocean-100">
            <li>Agents that use tools, skills, documents and MCP servers</li>
            <li>Teams of agents and visual workflows</li>
            <li>Approval by a person before anything is changed or sent</li>
            <li>Costs, limits and a history of every step</li>
          </ul>
        </div>

        <div className="p-8 sm:p-10">
          <div className="mb-6 flex items-center gap-2 lg:hidden">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-ocean-500 to-ocean-700 text-sm font-bold text-white">
              O
            </span>
            <span className="font-semibold text-slate-900">OrchestAI</span>
          </div>

          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            {mode === 'login' ? 'Sign in to your workspace' : 'Create your account'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {mode === 'login'
              ? canRegister
                ? 'Use your email address and password.'
                : 'You need an invitation link to create an account here.'
              : options?.firstAccount
                ? 'This is the first account, so it becomes the admin of this installation.'
                : invite
                  ? 'Use the email address that was invited.'
                  : 'You get your own workspace, and you can create team workspaces.'}
          </p>

          <div className="mt-6 grid grid-cols-2 rounded-lg bg-slate-100 p-1 text-sm">
            <button
              type="button"
              aria-pressed={mode === 'login'}
              onClick={() => {
                setMode('login');
                setFieldErrors({});
                setError(null);
              }}
              className={cx(
                'rounded-md py-1.5 font-medium transition-colors',
                mode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-800',
              )}
            >
              Sign in
            </button>
            <button
              type="button"
              disabled={!canRegister}
              aria-pressed={mode === 'register'}
              onClick={() => {
                setMode('register');
                setFieldErrors({});
                setError(null);
              }}
              className={cx(
                'rounded-md py-1.5 font-medium transition-colors',
                mode === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-800',
              )}
            >
              Create account
            </button>
          </div>

          <form onSubmit={onSubmit} className="mt-5 space-y-4" noValidate>
            {mode === 'register' && (
              <Field label="Name" htmlFor="name" error={fieldErrors.name}>
                <Input
                  id="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Your name"
                  autoComplete="name"
                  required
                />
              </Field>
            )}
            <Field label="Email" htmlFor="email" error={fieldErrors.email}>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                required
              />
            </Field>
            <Field label="Password" htmlFor="password" error={fieldErrors.password}>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="At least 8 characters"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                required
              />
            </Field>

            {error && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {error}
              </p>
            )}

            <Button type="submit" loading={loading} className="w-full">
              {mode === 'login' ? 'Sign in' : 'Create account'}
            </Button>
          </form>

          {mode === 'login' && (
            <p className="mt-4 text-xs text-slate-500">Forgot your password? OrchestAI sends no email. Ask the person who runs this server to reset it.</p>
          )}
          {options?.demoAccount && (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs leading-relaxed text-slate-600">
            Demo account: <span className="font-medium text-slate-700">demo@orchestai.local</span> /{' '}
            <span className="font-medium text-slate-700">orchestai-demo</span> (local development only).
          </div>
          )}
        </div>
      </div>
    </main>
  );
}
