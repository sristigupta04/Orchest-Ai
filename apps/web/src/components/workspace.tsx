'use client';

import { createContext, useCallback, useContext, useState, type FormEvent, type ReactNode } from 'react';
import type { WorkspacePermission } from '@orchestai/shared/client';
import { api, errorMessage, getWorkspaceId, setWorkspaceId } from '@/lib/api';
import { useAction } from '@/lib/useResource';
import type { WorkspaceDto } from '@/lib/types';
import { Button, ErrorBanner, Field, Input, Modal, Select } from './ui';

interface WorkspaceState {
  workspaces: WorkspaceDto[];
  workspace: WorkspaceDto | null;
  error: string | null;
  /** For showing or disabling controls. The API checks every permission itself. */
  can: (permission: WorkspacePermission) => boolean;
  select: (id: string) => void;
  reload: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function useWorkspace(): WorkspaceState {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return value;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [workspace, setWorkspace] = useState<WorkspaceDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const response = await api<{ workspaces: WorkspaceDto[] }>('/workspaces');
      // The saved workspace may be gone, for example after being removed from a team.
      const saved = getWorkspaceId();
      const current = response.workspaces.find((item) => item.id === saved) ?? response.workspaces[0];
      setWorkspaceId(current.id);
      setWorkspaces(response.workspaces);
      setWorkspace(current);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  const select = (id: string) => {
    const next = workspaces.find((item) => item.id === id);
    if (!next) return;
    setWorkspaceId(id);
    setWorkspace(next);
  };

  return (
    <WorkspaceContext.Provider
      value={{
        workspaces,
        workspace,
        error,
        can: (permission) => workspace?.permissions.includes(permission) ?? false,
        select,
        reload,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function WorkspaceSwitcher() {
  const { workspaces, workspace, select, reload } = useWorkspace();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const action = useAction();

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const done = await action.run(async () => {
      const response = await api<{ workspace: WorkspaceDto }>('/workspaces', { method: 'POST', body: { name } });
      setWorkspaceId(response.workspace.id);
      await reload();
    });
    if (done) {
      setCreating(false);
      setName('');
    }
  };

  return (
    <div className="px-3 pb-4">
      <label htmlFor="workspace-switcher" className="sr-only">
        Workspace
      </label>
      <Select acts id="workspace-switcher" value={workspace?.id ?? ''} onChange={(event) => select(event.target.value)}>
        {workspaces.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Select>
      <div className="mt-1.5 flex items-center justify-between px-1 text-xs text-slate-500">
        <span className="capitalize">{workspace?.role}</span>
        <button type="button" onClick={() => setCreating(true)} className="font-medium text-ocean-700 hover:text-ocean-800">
          New team
        </button>
      </div>
      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="New team workspace"
        description="Projects, agents and runs in a team workspace are shared with its members."
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button type="submit" form="workspace-form" loading={action.busy} disabled={name.trim().length < 2}>
              Create workspace
            </Button>
          </>
        }
      >
        <form id="workspace-form" onSubmit={(event) => void create(event)} className="space-y-4">
          <Field label="Name" htmlFor="workspace-name">
            <Input id="workspace-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} data-autofocus />
          </Field>
          {action.error && <ErrorBanner message={action.error} />}
        </form>
      </Modal>
    </div>
  );
}
