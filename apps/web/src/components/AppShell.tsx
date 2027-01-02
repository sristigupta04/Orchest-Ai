'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, clearSession, getStoredUser, getToken } from '@/lib/api';
import type { UserDto } from '@/lib/types';
import { useKeepFocus } from '@/lib/useKeepFocus';
import { cx, ErrorBanner, Spinner } from './ui';
import { useWorkspace, WorkspaceProvider, WorkspaceSwitcher } from './workspace';

interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
}

function Icon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

const BELL = 'M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16Zm4 5h4';

const NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  {
    label: '',
    items: [
      { href: '/dashboard', label: 'Overview', icon: <Icon path="M4 13h6V4H4v9Zm10 7h6V11h-6v9ZM4 20h6v-4H4v4ZM14 8h6V4h-6v4Z" /> },
      { href: '/notifications', label: 'Notifications', icon: <Icon path={BELL} /> },
    ],
  },
  {
    label: 'Work',
    items: [
      { href: '/tasks/new', label: 'New task', icon: <Icon path="M12 5v14M5 12h14" /> },
      { href: '/chat', label: 'Chat', icon: <Icon path="M4 5h16v11H9l-5 4V5Z" /> },
      { href: '/tasks', label: 'Tasks', icon: <Icon path="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" /> },
      { href: '/projects', label: 'Projects', icon: <Icon path="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /> },
      { href: '/runs', label: 'Runs', icon: <Icon path="M3 12h4l2.5-7 5 14 2.5-7h4" /> },
      { href: '/approvals', label: 'Approvals', icon: <Icon path="M9 12l2 2 4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /> },
    ],
  },
  {
    label: 'Build',
    items: [
      { href: '/workflows', label: 'Workflows', icon: <Icon path="M4 4h6v5H4V4Zm10 11h6v5h-6v-5ZM7 9v6a2 2 0 0 0 2 2h5" /> },
      { href: '/agents', label: 'Agents', icon: <Icon path="M12 3v3m-6 3h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm4 5h.01M14 13h.01M9 17h6" /> },
      { href: '/skills', label: 'Skills', icon: <Icon path="M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2V5Zm0 15a2 2 0 0 0 2 2h13v-4M8 7h7M8 11h5" /> },
      { href: '/knowledge', label: 'Knowledge', icon: <Icon path="M5 3h9l5 5v13H5V3Zm9 0v5h5M8 13h8M8 17h5" /> },
      { href: '/memory', label: 'Memory', icon: <Icon path="M6 3h12v18l-6-4-6 4V3Z" /> },
      { href: '/tools', label: 'Tools', icon: <Icon path="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4 2.5-2.5Z" /> },
    ],
  },
  {
    label: 'Connect',
    items: [
      { href: '/models', label: 'Models', icon: <Icon path="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9l8-4.5M12 12v9M12 12L4 7.5" /> },
      { href: '/integrations', label: 'Integrations', icon: <Icon path="M9 7V3m6 4V3M6 7h12v4a6 6 0 0 1-12 0V7Zm6 10v4" /> },
      { href: '/mcp', label: 'MCP servers', icon: <Icon path="M6 4h12v6H6V4Zm0 10h12v6H6v-6Zm3-7h.01M9 17h.01M12 10v4" /> },
    ],
  },
  {
    label: 'Manage',
    items: [
      { href: '/usage', label: 'Usage', icon: <Icon path="M5 20V10m7 10V4m7 16v-7" /> },
      { href: '/logs', label: 'Logs', icon: <Icon path="M5 4h14v16H5V4Zm3 5h8M8 13h8M8 17h4" /> },
      { href: '/workspace', label: 'Workspace', icon: <Icon path="M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20m6-9a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm10 9v-1.5a3.5 3.5 0 0 0-2.5-3.4M15 4.2a3.5 3.5 0 0 1 0 6.6" /> },
      { href: '/settings', label: 'Settings', icon: <Icon path="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8-3a8 8 0 0 1-.1 1.2l2 1.5-2 3.4-2.3-.9a8 8 0 0 1-2.1 1.2L15 21h-4l-.5-2.6a8 8 0 0 1-2.1-1.2l-2.3.9-2-3.4 2-1.5A8 8 0 0 1 6 12a8 8 0 0 1 .1-1.2l-2-1.5 2-3.4 2.3.9a8 8 0 0 1 2.1-1.2L11 3h4l.5 2.6a8 8 0 0 1 2.1 1.2l2.3-.9 2 3.4-2 1.5c.1.4.1.8.1 1.2Z" /> },
      { href: '/system', label: 'System status', icon: <Icon path="M4 5h16v6H4V5Zm0 8h16v6H4v-6ZM8 8h.01M8 16h.01" /> },
    ],
  },
];

function isActive(pathname: string, href: string): boolean {
  if (href === '/runs') return pathname === '/runs' || pathname.startsWith('/runs/');
  return pathname === href || (['/projects', '/workflows', '/chat'].includes(href) && pathname.startsWith(`${href}/`));
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <WorkspaceProvider>
      <Shell>{children}</Shell>
    </WorkspaceProvider>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const { workspace, error: workspaceError, reload: reloadWorkspaces } = useWorkspace();
  const pathname = usePathname();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<UserDto | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [unread, setUnread] = useState(0);
  const menu = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);
  /** Where the focus goes when the menu of small screens closes. Empty while it was never open. */
  const afterMenu = useRef<'button' | 'page' | null>(null);
  useKeepFocus('main');

  const closeMenu = (next: 'button' | 'page') => {
    if (sidebarOpen) afterMenu.current = next;
    setSidebarOpen(false);
  };
  useEffect(() => {
    if (sidebarOpen) {
      menu.current?.querySelector<HTMLElement>('button, a')?.focus();
      // On a wide screen the menu is always there, and nothing may stay blocked behind it.
      const wide = window.matchMedia('(min-width: 1024px)');
      const close = () => wide.matches && setSidebarOpen(false);
      wide.addEventListener('change', close);
      return () => wide.removeEventListener('change', close);
    }
    (afterMenu.current === 'button' ? menuButton : afterMenu.current === 'page' ? main : null)?.current?.focus({ preventScroll: true });
    afterMenu.current = null;
  }, [sidebarOpen]);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/login');
      return;
    }
    setUser(getStoredUser());
    setReady(true);
    api<{ user: UserDto }>('/auth/me')
      .then((response) => setUser(response.user))
      .catch(() => undefined);
    void reloadWorkspaces();
  }, [router, reloadWorkspaces]);

  useEffect(() => {
    setSidebarOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!ready || !workspace) return;
    let active = true;
    const load = () => {
      api<{ approvals: unknown[] }>('/approvals?status=pending&limit=50')
        .then((response) => {
          if (active) setPendingApprovals(response.approvals.length);
        })
        .catch(() => undefined);
      api<{ unread: number }>('/notifications?limit=1')
        .then((response) => {
          if (active) setUnread(response.unread);
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [ready, pathname, workspace]);

  const signOut = () => {
    clearSession();
    router.replace('/login');
  };

  if (!ready || !workspace) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        {workspaceError ? (
          <ErrorBanner message={workspaceError} onRetry={() => void reloadWorkspaces()} />
        ) : (
          <Spinner className="h-6 w-6 text-ocean-600" />
        )}
      </div>
    );
  }

  const initials = (user?.name || user?.email || '?')
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <div className="min-h-screen lg:flex">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-ocean-800 focus:outline-none focus:ring-2 focus:ring-ocean-700">
        Skip to content
      </a>
      <p role="status" className="sr-only">
        {[pendingApprovals > 0 && `${pendingApprovals} ${pendingApprovals === 1 ? 'approval' : 'approvals'} waiting`, unread > 0 && `${unread} unread ${unread === 1 ? 'notification' : 'notifications'}`].filter(Boolean).join(', ')}
      </p>
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden"
          onClick={() => closeMenu('button')}
          aria-hidden="true"
        />
      )}

      <aside
        id="main-menu"
        ref={menu}
        onKeyDown={(event) => event.key === 'Escape' && !(event.target as HTMLElement).closest('dialog') && closeMenu('button')}
        onClick={(event) => (event.target as HTMLElement).closest('a') && closeMenu('page')}
        className={cx(
          'fixed inset-y-0 left-0 z-40 flex w-64 transform flex-col border-r border-slate-200 bg-white lg:visible lg:sticky lg:top-0 lg:h-screen lg:translate-x-0',
          // A closed menu must not take the focus. It hides after it has moved out.
          sidebarOpen ? 'visible translate-x-0 transition-transform' : 'invisible -translate-x-full transition-[transform,visibility]',
        )}
      >
        <button
          type="button"
          onClick={() => closeMenu('button')}
          aria-label="Close navigation menu"
          className="absolute right-3 top-5 rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
        >
          <Icon path="M6 6l12 12M18 6L6 18" />
        </button>
        <Link href="/dashboard" className="flex items-center gap-2.5 px-5 py-5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-ocean-500 to-ocean-700 text-sm font-bold text-white shadow-sm">
            O
          </span>
          <span className="text-base font-semibold tracking-tight text-slate-900">OrchestAI</span>
        </Link>

        <WorkspaceSwitcher />

        <nav className="flex-1 space-y-4 overflow-y-auto px-3 pb-4" aria-label="Main navigation">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              {group.label && (
                <h2 className="px-3 pb-1 text-xs font-medium text-slate-500" id={`nav-${group.label}`}>
                  {group.label}
                </h2>
              )}
              <ul className="space-y-0.5" aria-labelledby={group.label ? `nav-${group.label}` : undefined}>
          {group.items.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cx(
                  'flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
                  active
                    ? 'bg-ocean-50 font-medium text-ocean-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                )}
              >
                <span className={active ? 'text-ocean-600' : 'text-slate-500'}>{item.icon}</span>
                <span className="flex-1">{item.label}</span>
                {item.href === '/approvals' && pendingApprovals > 0 && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                    {pendingApprovals}
                    <span className="sr-only"> waiting</span>
                  </span>
                )}
                {item.href === '/notifications' && unread > 0 && (
                  <span className="rounded-full bg-ocean-100 px-2 py-0.5 text-xs font-semibold text-ocean-800">
                    {unread}
                    <span className="sr-only"> unread</span>
                  </span>
                )}
              </Link>
              </li>
            );
          })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="border-t border-slate-100 p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ocean-100 text-xs font-semibold text-ocean-700">
              {initials}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800">{user?.name || 'Account'}</p>
              <p className="truncate text-xs text-slate-500">{user?.email}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={signOut}
            className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
          >
            Sign out
          </button>
        </div>
      </aside>

      <div inert={sidebarOpen} className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-4 py-3 backdrop-blur lg:hidden">
          <button
            ref={menuButton}
            type="button"
            aria-expanded={sidebarOpen}
            aria-controls="main-menu"
            onClick={() => setSidebarOpen(true)}
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100"
            aria-label="Open navigation menu"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-5 w-5" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <Link href="/dashboard" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-ocean-500 to-ocean-700 text-xs font-bold text-white">
              O
            </span>
            OrchestAI
          </Link>
          <div className="flex items-center gap-2">
            <Link
              href="/notifications"
              aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
              className="relative rounded-lg p-2 text-slate-600 hover:bg-slate-100"
            >
              <Icon path={BELL} />
              {unread > 0 && <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-ocean-600 ring-2 ring-white" />}
            </Link>
            <Link href="/tasks/new" className="rounded-lg bg-ocean-600 px-2.5 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-ocean-700">
              New task
            </Link>
          </div>
        </header>

        <main key={workspace.id} id="main" ref={main} tabIndex={-1} className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 focus:outline-none sm:px-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </div>
  );
}
