'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api } from '@/lib/api';
import { approvalName, relativeTime } from '@/lib/format';
import type { AgentProfileDto, ProjectDto, RunStatus } from '@/lib/types';
import { useAction, useResource } from '@/lib/useResource';
import { Answer } from './Answer';
import { RunFiles, type RunFileDto } from './RunFiles';
import { Button, Card, ConfirmDialog, cx, EmptyState, ErrorBanner, Field, Input, JsonBlock, LoadingBlock, Modal, PageHeader, Select, Spinner, Textarea } from './ui';
import { useWorkspace } from './workspace';
import { LinkButton } from './LinkButton';

interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
  agentId: string;
  agent: { id: string; name: string; enabled: boolean };
  project: { id: string; name: string };
}
interface Message {
  id: string;
  text: string;
  createdAt: string;
  agentName: string;
  run: {
    id: string;
    status: RunStatus;
    answer: string | null;
    partial: boolean;
    error: string | null;
    toolExecutions: Array<{ id: string; toolName: string; status: string }>;
    approvals: Array<{ id: string; toolName: string; toolInput: unknown; reason: string }>;
    files: RunFileDto[];
  };
}

const ACTIVE: RunStatus[] = ['queued', 'running', 'awaiting_approval'];

/** Sends with Enter, like other chats. Shift and Enter make a new line. */
function Composer({ label, busy, disabled, onSend }: { label: string; busy: boolean; disabled?: boolean; onSend: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!text.trim() || busy || disabled) return;
    if (!(await onSend(text))) return;
    setText('');
    field.current?.focus({ preventScroll: true });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) void send(event);
  };
  return (
    <form onSubmit={(event) => void send(event)}>
      <label htmlFor="chat-message" className="mb-1.5 block text-sm font-medium text-slate-700">
        {label}
      </label>
      <Textarea ref={field} id="chat-message" value={text} onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} maxLength={8000} aria-describedby="chat-keys" />
      <div className="mt-2 flex items-center justify-between gap-3">
        <p id="chat-keys" className="text-xs text-slate-500">
          Enter sends. Shift and Enter start a new line.
        </p>
        <Button type="submit" loading={busy} disabled={disabled || !text.trim()}>
          Send
        </Button>
      </div>
    </form>
  );
}

export function ChatPage({ id }: { id?: string }) {
  const { can } = useWorkspace();
  const list = useResource<{ conversations: Conversation[] }>('/conversations');
  const conversations = list.data?.conversations;
  return (
    <div>
      <PageHeader
        title="Chat"
        description="Talk to one of your agents. Only you see your chats. People who decide approvals see the messages that wait for them."
        actions={id && <LinkButton href="/chat">New chat</LinkButton>}
      />
      {list.error && <ErrorBanner message={list.error} onRetry={() => void list.reload()} />}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <div className="min-w-0 lg:order-2">
          {id ? <Thread key={id} id={id} onChange={() => void list.reload()} /> : can('tasks.create') ? <NewChat /> : <Card><EmptyState title="Your role cannot start chats" description="Ask an owner or admin of this workspace for the member role." /></Card>}
        </div>
        <nav aria-label="Your chats" className="min-w-0 lg:order-1">
          <h2 className="mb-2 text-sm font-semibold text-slate-900">Your chats</h2>
          {!conversations && !list.error && <LoadingBlock />}
          {conversations?.length === 0 && <p className="text-sm text-slate-500">No chats yet.</p>}
          <ul className="space-y-0.5">
            {conversations?.map((chat) => (
              <li key={chat.id}>
                <Link
                  href={`/chat/${chat.id}`}
                  aria-current={chat.id === id ? 'page' : undefined}
                  className={cx('block rounded-lg px-3 py-2', chat.id === id ? 'bg-ocean-50 text-ocean-700' : 'text-slate-700 hover:bg-slate-100')}
                >
                  <span className="block truncate text-sm font-medium">{chat.title}</span>
                  <span className="block truncate text-xs text-slate-600">
                    {chat.agent.name}, {relativeTime(chat.updatedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}

function NewChat() {
  const router = useRouter();
  const agents = useResource<{ agents: AgentProfileDto[] }>('/agents');
  const projects = useResource<{ projects: ProjectDto[] }>('/projects');
  const [agentId, setAgentId] = useState('');
  const [projectId, setProjectId] = useState('');
  const action = useAction();
  const usable = agents.data?.agents.filter((agent) => agent.enabled) ?? [];
  const chosen = usable.find((agent) => agent.id === agentId) ?? usable[0];
  if (agents.error) return <ErrorBanner message={agents.error} onRetry={() => void agents.reload()} />;
  if (!agents.data) return <LoadingBlock label="Loading agents…" />;
  if (!chosen) return <Card><EmptyState title="No agent is turned on" action={<LinkButton href="/agents">Go to agents</LinkButton>} /></Card>;
  const start = (message: string) =>
    action.run(async () => {
      const { conversation } = await api<{ conversation: { id: string } }>('/conversations', {
        method: 'POST',
        body: { agentId: chosen.id, message, ...(projectId ? { projectId } : {}) },
      });
      router.push(`/chat/${conversation.id}`);
    });
  return (
    <Card className="space-y-4 p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Agent" htmlFor="chat-agent" hint={chosen.description || undefined}>
          <Select id="chat-agent" value={chosen.id} onChange={(event) => setAgentId(event.target.value)}>
            {usable.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Project" htmlFor="chat-project" hint="The agent can read the documents and notes of this project.">
          <Select id="chat-project" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">First project</option>
            {projects.data?.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {action.error && <ErrorBanner message={action.error} />}
      <Composer label="Your message" busy={action.busy} onSend={start} />
    </Card>
  );
}

function Thread({ id, onChange }: { id: string; onChange: () => void }) {
  const router = useRouter();
  const { can } = useWorkspace();
  const { data, error, reload } = useResource<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`);
  const agents = useResource<{ agents: AgentProfileDto[] }>('/agents');
  const action = useAction();
  const [title, setTitle] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  const messages = data?.messages;
  const last = messages?.at(-1);
  const active = last && ACTIVE.includes(last.run.status) ? last.run : null;
  const activeId = active?.id;
  useEffect(() => {
    if (!activeId) return;
    const timer = setInterval(() => void reload(), 1500);
    return () => clearInterval(timer);
  }, [activeId, reload]);
  // Follows the chat when a message or an answer arrives.
  const progress = `${messages?.length}:${last?.run.status}`;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [progress]);

  if (error && !data) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!data || !messages) return <LoadingBlock label="Loading chat…" />;
  const { conversation } = data;
  const change = (path: string, options: { method: 'POST' | 'PATCH'; body?: object }) =>
    action.run(async () => {
      await api(path, options);
      await reload();
      onChange();
    });

  return (
    <Card className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-slate-900">{conversation.title}</h2>
          <p className="text-xs text-slate-500">Project {conversation.project.name}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {can('tasks.create') && (
            <Select
              acts
              aria-label="Agent that answers"
              className="w-auto max-w-44 py-1.5 text-xs"
              value={conversation.agentId}
              disabled={Boolean(active)}
              onChange={(event) => void change(`/conversations/${id}`, { method: 'PATCH', body: { agentId: event.target.value } })}
            >
              {(agents.data?.agents ?? [conversation.agent]).filter((agent) => agent.enabled || agent.id === conversation.agentId).map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </Select>
          )}
          <Button size="sm" variant="secondary" onClick={() => setTitle(conversation.title)}>
            Rename
          </Button>
          <Button size="sm" variant="danger-outline" disabled={Boolean(active)} onClick={() => setDeleting(true)}>
            Delete
          </Button>
        </div>
      </div>

      <div role="log" aria-label="Messages">
        <ol className="space-y-6 px-5 py-5">
        {messages.map((message) => (
          <li key={message.id} className="space-y-4">
            <div className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-ocean-50 px-4 py-2.5 text-sm text-slate-900">
              <span className="sr-only">You: </span>
              {message.text}
            </div>
            <div>
              <p className="mb-1 text-xs font-medium text-slate-600">{message.agentName}</p>
              <Reply message={message} onDecided={() => void reload()} />
            </div>
          </li>
        ))}
        </ol>
      </div>
      <div ref={end} />

      <div className="border-t border-slate-100 p-5">
        {action.error && <div className="mb-3"><ErrorBanner message={action.error} /></div>}
        {active && can('runs.cancel') && (
          <Button size="sm" variant="secondary" className="mb-3" loading={action.busy} onClick={() => void change(`/runs/${active.id}/cancel`, { method: 'POST' })}>
            Stop
          </Button>
        )}
        {can('tasks.create') ? (
          <Composer
            label={active ? 'Your next message (after this answer)' : 'Your message'}
            busy={action.busy}
            disabled={Boolean(active)}
            onSend={(message) => change(`/conversations/${id}/messages`, { method: 'POST', body: { message } })}
          />
        ) : (
          <p className="text-sm text-slate-500">Your role can read this chat but cannot continue it.</p>
        )}
      </div>

      <Modal
        open={title !== null}
        onClose={() => setTitle(null)}
        title="Rename chat"
        footer={
          <>
            <Button variant="secondary" onClick={() => setTitle(null)}>
              Cancel
            </Button>
            <Button
              disabled={!title?.trim()}
              loading={action.busy}
              onClick={async () => {
                if (await change(`/conversations/${id}`, { method: 'PATCH', body: { title } })) setTitle(null);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <Field label="Name" htmlFor="chat-title" error={action.error}>
          <Input id="chat-title" data-autofocus value={title ?? ''} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
        </Field>
      </Modal>
      <ConfirmDialog
        open={deleting}
        title="Delete this chat?"
        description="The messages, answers, files and logs of this chat are deleted. This cannot be undone."
        confirmLabel="Delete chat"
        loading={action.busy}
        error={action.error}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          void action.run(async () => {
            await api(`/conversations/${id}`, { method: 'DELETE' });
            router.replace('/chat');
          })
        }
      />
    </Card>
  );
}

function Reply({ message: { run }, onDecided }: { message: Message; onDecided: () => void }) {
  const tools = run.toolExecutions.filter((call) => call.status === 'succeeded' || call.status === 'completed').map((call) => call.toolName);
  const working = run.toolExecutions.find((call) => call.status === 'running');
  return (
    <div className="space-y-3">
      {run.status === 'queued' && <Waiting text="Waiting for a worker…" />}
      {run.status === 'running' && <Waiting text={working ? `Using ${working.toolName}…` : 'Working on it…'} />}
      {run.approvals.map((approval) => (
        <Decision key={approval.id} approval={approval} onDecided={onDecided} />
      ))}
      {run.answer && <Answer>{run.answer}</Answer>}
      {run.partial && <p className="text-xs text-amber-800">The agent reached a limit, so this answer may be incomplete.</p>}
      {run.status === 'completed' && !run.answer && <p className="text-sm text-slate-500">The agent finished without an answer.</p>}
      {run.status === 'failed' && <p className="text-sm text-rose-700">{run.error ?? 'The agent could not answer.'}</p>}
      {run.status === 'cancelled' && <p className="text-sm text-slate-500">Stopped.</p>}
      {run.status === 'rejected' && <p className="text-sm text-slate-500">The approval was rejected, so the agent stopped.</p>}
      {run.files.length > 0 && <RunFiles runId={run.id} files={run.files} />}
      <p className="text-xs text-slate-500">
        {tools.length > 0 && `Used ${[...new Set(tools)].join(', ')}. `}
        <Link href={`/runs/${run.id}`} className="inline-block py-1 font-medium text-ocean-700 underline hover:text-ocean-800">
          Details<span className="sr-only"> of this answer</span>
        </Link>
      </p>
    </div>
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-slate-600">
      <Spinner /> {text}
    </p>
  );
}

function Decision({ approval, onDecided }: { approval: Message['run']['approvals'][number]; onDecided: () => void }) {
  const { can } = useWorkspace();
  const action = useAction();
  const decide = (choice: 'approve' | 'reject') =>
    void action.run(async () => {
      await api(`/approvals/${approval.id}/${choice}`, { method: 'POST', body: {} });
      onDecided();
    });
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-4">
      <p className="text-sm font-medium text-slate-900">The agent wants to use {approvalName(approval.toolName)}</p>
      <p className="mt-0.5 text-sm text-slate-600">{approval.reason}</p>
      <JsonBlock value={approval.toolInput} className="mt-2 max-h-44 bg-white" />
      {action.error && <p role="alert" className="mt-2 text-sm text-rose-700">{action.error}</p>}
      {can('approvals.decide') ? (
        <div className="mt-3 flex gap-2">
          <Button size="sm" loading={action.busy} onClick={() => decide('approve')}>
            Approve
          </Button>
          <Button size="sm" variant="danger-outline" disabled={action.busy} onClick={() => decide('reject')}>
            Reject
          </Button>
        </div>
      ) : (
        <p className="mt-2 text-sm text-slate-600">A person with the right to approve has been told.</p>
      )}
    </div>
  );
}
