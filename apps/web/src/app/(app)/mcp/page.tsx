'use client';

import { useState, type FormEvent } from 'react';
import { createMcpServerSchema, type McpAuthInput } from '@orchestai/shared/client';
import { api } from '@/lib/api';
import { formatDate, relativeTime } from '@/lib/format';
import type { McpServerDto, McpToolDto } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { TryTool } from '@/components/TryTool';
import { Button, Card, ConfirmDialog, cx, EmptyState, ErrorBanner, Field, Input, LoadingBlock, Modal, PageHeader, Select } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';

interface ServerList {
  servers: McpServerDto[];
  localServers: string[];
  redirectUrl: string;
}

/** Every step is a fact about a real exchange with the server, not about its settings. */
function Steps({ server }: { server: McpServerDto }) {
  const steps = [
    { label: 'Configured', done: true, note: 'Saved here.' },
    {
      label: 'Authenticated',
      done: server.auth === 'none' ? null : server.authenticatedAt !== null,
      note: server.auth === 'none' ? 'This server needs no sign-in.' : server.authenticatedAt ? formatDate(server.authenticatedAt) : 'The server has not accepted a sign-in yet.',
    },
    { label: 'Connected', done: server.connectedAt !== null, note: server.connectedAt ? formatDate(server.connectedAt) : 'No working connection.' },
    { label: 'Tested', done: server.testedAt !== null, note: server.testedAt ? `A tool answered on ${formatDate(server.testedAt)}` : 'No tool has answered yet.' },
  ];
  return (
    <ol className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Connection steps">
      {steps.map(({ label, done, note }) => (
        <li key={label} title={note} className={cx('flex items-center gap-1.5', done ? 'text-emerald-800' : 'text-slate-600')}>
          <span aria-hidden="true" className={cx('h-2 w-2 rounded-full', done ? 'bg-emerald-600' : 'border border-slate-400')} />
          {label}
          <span className="sr-only">: {done ? 'yes' : done === null ? 'not needed' : 'no'}. </span>
          {done === null && <span aria-hidden="true">(not needed)</span>}
        </li>
      ))}
    </ol>
  );
}

type AuthType = McpAuthInput['type'];
const AUTH_LABELS: Record<AuthType, string> = {
  none: 'No sign-in',
  oauth: 'Sign in at the server (OAuth)',
  bearer: 'Access token',
  header: 'Own header',
};

function AuthFields({ type, values, onType, onValues }: { type: AuthType; values: { name: string; secret: string }; onType: (type: AuthType) => void; onValues: (values: { name: string; secret: string }) => void }) {
  return (
    <>
      <Field label="Sign-in" htmlFor="mcp-auth">
        <Select id="mcp-auth" value={type} onChange={(event) => onType(event.target.value as AuthType)}>
          {Object.entries(AUTH_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      {type === 'header' && (
        <Field label="Header name" htmlFor="mcp-header">
          <Input id="mcp-header" value={values.name} placeholder="x-api-key" onChange={(event) => onValues({ ...values, name: event.target.value })} />
        </Field>
      )}
      {(type === 'bearer' || type === 'header') && (
        <Field label={type === 'bearer' ? 'Token' : 'Header value'} htmlFor="mcp-secret" hint="Stored encrypted. Nobody can read it again here.">
          <Input id="mcp-secret" type="password" autoComplete="off" value={values.secret} onChange={(event) => onValues({ ...values, secret: event.target.value })} />
        </Field>
      )}
    </>
  );
}

const toAuth = (type: AuthType, { name, secret }: { name: string; secret: string }): McpAuthInput =>
  type === 'bearer' ? { type, token: secret } : type === 'header' ? { type, name, value: secret } : { type };

function AddDialog({ localServers, onClose, onAdded }: { localServers: string[]; onClose: () => void; onAdded: (server: McpServerDto) => void }) {
  const { can } = useWorkspace();
  const canManage = can('tools.manage');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState<string | null>(null);
  const [scope, setScope] = useState<'workspace' | 'personal'>(canManage ? 'workspace' : 'personal');
  const [transport, setTransport] = useState<'http' | 'local'>('http');
  const [url, setUrl] = useState('');
  const [localKey, setLocalKey] = useState(localServers[0] ?? '');
  const [type, setType] = useState<AuthType>('none');
  const [secret, setSecret] = useState({ name: '', secret: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { busy, error, run } = useAction();
  const shownSlug = slug ?? name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^[0-9]+/, '').slice(0, 16);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = createMcpServerSchema.safeParse({
      name,
      slug: shownSlug,
      scope,
      transport,
      ...(transport === 'http' ? { url, auth: toAuth(type, secret) } : { localKey }),
    });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((issue) => [String(issue.path[0]), issue.message])));
      return;
    }
    setErrors({});
    await run(async () => {
      const { server } = await api<{ server: McpServerDto }>('/mcp/servers', { method: 'POST', body: parsed.data });
      onAdded(server);
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Add an MCP server"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="mcp-form" loading={busy}>
            Add and connect
          </Button>
        </>
      }
    >
      <form id="mcp-form" onSubmit={(event) => void submit(event)} className="space-y-4" noValidate>
        <Field label="Name" htmlFor="mcp-name" error={errors.name}>
          <Input id="mcp-name" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Short name" htmlFor="mcp-slug" error={errors.slug} hint={`Used in tool names, for example mcp_${shownSlug || 'name'}_search. It cannot change later.`}>
          <Input id="mcp-slug" value={shownSlug} maxLength={16} onChange={(event) => setSlug(event.target.value)} />
        </Field>
        <Field label="Who can use it" htmlFor="mcp-scope" hint="Results of personal servers still appear in the runs you start, which your workspace can see.">
          <Select id="mcp-scope" value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}>
            {canManage && <option value="workspace">Everyone in this workspace</option>}
            <option value="personal">Only tasks that I start</option>
          </Select>
        </Field>
        {canManage && localServers.length > 0 && (
          <Field label="Kind" htmlFor="mcp-transport">
            <Select id="mcp-transport" value={transport} onChange={(event) => setTransport(event.target.value as typeof transport)}>
              <option value="http">Remote server (web address)</option>
              <option value="local">Program on this server, allowed by the operator</option>
            </Select>
          </Field>
        )}
        {transport === 'local' ? (
          <Field label="Program" htmlFor="mcp-local" error={errors.localKey}>
            <Select id="mcp-local" value={localKey} onChange={(event) => setLocalKey(event.target.value)}>
              {localServers.map((key) => (
                <option key={key}>{key}</option>
              ))}
            </Select>
          </Field>
        ) : (
          <>
            <Field label="Address" htmlFor="mcp-url" error={errors.url}>
              <Input id="mcp-url" type="url" value={url} placeholder="https://example.com/mcp" onChange={(event) => setUrl(event.target.value)} />
            </Field>
            <AuthFields type={type} values={secret} onType={setType} onValues={setSecret} />
            {errors.auth && <ErrorBanner message={errors.auth} />}
          </>
        )}
        {error && <ErrorBanner message={error} />}
      </form>
    </Modal>
  );
}

function SignInDialog({ server, onClose, onSaved }: { server: McpServerDto; onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState<AuthType>(server.auth === 'header' ? 'bearer' : server.auth);
  const [secret, setSecret] = useState({ name: '', secret: '' });
  const { busy, error, run } = useAction();
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(async () => void (await api(`/mcp/servers/${server.id}`, { method: 'PATCH', body: { auth: toAuth(type, secret) } })))) onSaved();
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={`Sign-in for ${server.name}`}
      description="This replaces the saved sign-in."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="mcp-auth-form" loading={busy}>
            Save and connect
          </Button>
        </>
      }
    >
      <form id="mcp-auth-form" onSubmit={(event) => void save(event)} className="space-y-4">
        <AuthFields type={type} values={secret} onType={setType} onValues={setSecret} />
        {error && <ErrorBanner message={error} />}
      </form>
    </Modal>
  );
}

export default function McpPage() {
  const { can } = useWorkspace();
  const canManage = can('tools.manage');
  const { data, error, reload } = useResource<ServerList>('/mcp/servers');
  const [adding, setAdding] = useState(false);
  const [signingIn, setSigningIn] = useState<McpServerDto | null>(null);
  const [removing, setRemoving] = useState<McpServerDto | null>(null);
  const [trying, setTrying] = useState<McpToolDto | null>(null);
  const action = useAction();

  const change = (path: string, method: 'PATCH' | 'POST' | 'DELETE', body?: object) =>
    action.run(async () => {
      await api(`/mcp/servers/${path}`, { method, body });
      await reload();
    });
  const connect = (id: string) =>
    action.run(async () => {
      const { authorizationUrl } = await api<{ authorizationUrl: string | null }>(`/mcp/servers/${id}/connect`, { method: 'POST' });
      if (authorizationUrl) window.location.assign(authorizationUrl);
      else await reload();
    });

  return (
    <div>
      <PageHeader
        title="MCP servers"
        description="Servers that offer tools through the Model Context Protocol. Their tools follow the same rules as all others: limits, approvals and a record of each call."
        actions={can('agents.write') && <Button onClick={() => setAdding(true)}>Add server</Button>}
      />
      <div className="space-y-4">
        {error && <ErrorBanner message={error} onRetry={() => void reload()} />}
        {action.error && <ErrorBanner message={action.error} />}
        {!data && !error && <LoadingBlock label="Loading servers…" />}
        {data?.servers.length === 0 && (
          <Card>
            <EmptyState title="No MCP servers yet" description="Add the web address of a server. Many services publish one, for example for issue trackers, documents or databases." />
          </Card>
        )}
        {data?.servers.map((server) => {
          const canChange = server.userId ? can('agents.write') : canManage;
          return (
            <Card key={server.id} className="p-5">
              <h2 className="text-base font-semibold text-slate-900">{server.name}</h2>
              <p className="mt-0.5 break-all text-sm text-slate-600">
                {server.url ?? `Program "${server.localKey}" on this server`}. {server.userId ? 'Only for tasks that you start.' : 'For the whole workspace.'}
                {server.serverVersion && ` Reports itself as ${server.serverVersion}.`}
              </p>
              <Steps server={server} />
              {server.lastError && <p className="mt-2 break-words text-sm text-rose-700">{server.lastError}</p>}
              {!server.enabled && <p className="mt-2 text-sm text-amber-800">Switched off. Agents cannot use its tools.</p>}
              {canChange && (
                <div className="mt-4 flex flex-wrap gap-1.5">
                  <Button size="sm" variant={server.connectedAt ? 'secondary' : 'primary'} loading={action.busy} onClick={() => void connect(server.id)}>
                    {server.connectedAt ? 'Refresh tools' : server.auth === 'oauth' && !server.authenticatedAt ? 'Sign in' : 'Connect'}
                    <span className="sr-only"> {server.name}</span>
                  </Button>
                  {server.transport === 'http' && (
                    <Button size="sm" variant="secondary" onClick={() => setSigningIn(server)}>
                      Change sign-in<span className="sr-only"> {server.name}</span>
                    </Button>
                  )}
                  {server.connectedAt && (
                    <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => void change(`${server.id}/disconnect`, 'POST')}>
                      Disconnect<span className="sr-only"> {server.name}</span>
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => void change(server.id, 'PATCH', { enabled: !server.enabled })}>
                    {server.enabled ? 'Switch off' : 'Switch on'}
                    <span className="sr-only"> {server.name}</span>
                  </Button>
                  <Button size="sm" variant="ghost" className="!text-rose-700 hover:!bg-rose-50" onClick={() => setRemoving(server)}>
                    Remove<span className="sr-only"> {server.name}</span>
                  </Button>
                </div>
              )}
              {server.tools.length > 0 && (
                <details className="mt-4 text-sm">
                  <summary className="min-h-6 cursor-pointer font-medium text-slate-800">
                    {server.tools.filter(({ available }) => available).length} tools, checked {relativeTime(server.lastCheckedAt)}
                  </summary>
                  <ul className="mt-2 divide-y divide-slate-100">
                    {server.tools.map((tool) => (
                      <li key={tool.id} className="py-3">
                        <p className="break-all font-mono text-xs font-medium text-slate-900">{tool.toolName}</p>
                        <p className="mt-0.5 line-clamp-3 text-slate-600">{tool.description || 'The server gives no description.'}</p>
                        {!tool.available ? (
                          <p className="mt-1 text-xs text-amber-800">The server no longer offers this tool.</p>
                        ) : (
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-700">
                            <label className="flex min-h-6 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={tool.readOnly}
                                disabled={!canManage || action.busy}
                                onChange={(event) => void change(`${server.id}/tools/${tool.id}`, 'PATCH', { readOnly: event.target.checked })}
                              />
                              Only reads, so no approval needed
                              <span className="sr-only"> for {tool.name}</span>
                            </label>
                            <span className="text-slate-500">{tool.claimsReadOnly ? 'The server says it only reads.' : 'The server does not say that it only reads.'}</span>
                            {server.connectedAt && server.enabled && (tool.readOnly || can('approvals.decide')) && (
                              <button type="button" className="min-h-6 font-medium text-ocean-700 underline" onClick={() => setTrying(tool)}>
                                Try<span className="sr-only"> {tool.name}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </Card>
          );
        })}
        <p className="text-sm text-slate-600">
          Every tool needs approval until an owner or admin confirms that it only reads. If the server changes a tool later, it needs to be confirmed again.
        </p>
      </div>
      {adding && data && (
        <AddDialog
          localServers={data.localServers}
          onClose={() => setAdding(false)}
          onAdded={(server) => {
            setAdding(false);
            void connect(server.id).then(() => reload());
          }}
        />
      )}
      {signingIn && (
        <SignInDialog
          server={signingIn}
          onClose={() => setSigningIn(null)}
          onSaved={() => {
            setSigningIn(null);
            void connect(signingIn.id);
          }}
        />
      )}
      {trying && (
        <TryTool
          name={trying.toolName}
          access={trying.readOnly ? 'read' : 'write'}
          inputSchema={trying.inputSchema}
          onClose={() => {
            setTrying(null);
            void reload();
          }}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.name ?? ''}?`}
        description="The saved sign-in is deleted and agents lose its tools."
        confirmLabel="Remove"
        loading={action.busy}
        error={action.error}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void change(removing!.id, 'DELETE').then((done) => done && setRemoving(null))}
      />
    </div>
  );
}
