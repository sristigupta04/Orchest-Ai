/** Central role definitions. The API enforces them; the web app only uses them to hide controls. */

export const WORKSPACE_ROLES = ['owner', 'admin', 'member', 'approver', 'viewer'] as const;
export type WorkspaceRoleName = (typeof WORKSPACE_ROLES)[number];

export const WORKSPACE_PERMISSIONS = [
  'workspace.read',
  'workspace.manage',
  'workspace.delete',
  'members.manage',
  'projects.write',
  'projects.delete',
  'agents.write',
  'tasks.create',
  'runs.cancel',
  'approvals.decide',
  'tools.manage',
  'models.manage',
  'audit.read',
] as const;
export type WorkspacePermission = (typeof WORKSPACE_PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<WorkspaceRoleName, readonly WorkspacePermission[]> = {
  owner: WORKSPACE_PERMISSIONS,
  admin: WORKSPACE_PERMISSIONS.filter((permission) => permission !== 'workspace.delete'),
  // Members start work but cannot approve it, so a second person checks sensitive actions.
  member: ['workspace.read', 'projects.write', 'agents.write', 'tasks.create', 'runs.cancel'],
  approver: ['workspace.read', 'approvals.decide', 'runs.cancel'],
  viewer: ['workspace.read'],
};

export const ROLE_DESCRIPTIONS: Record<WorkspaceRoleName, string> = {
  owner: 'Full control, including deleting the workspace.',
  admin: 'Manages people, tools, models and approvals.',
  member: 'Creates projects, agents and tasks. Cannot approve actions.',
  approver: 'Approves or rejects actions. Cannot create work.',
  viewer: 'Can look, but not change anything.',
};

export function roleHasPermission(role: WorkspaceRoleName, permission: WorkspacePermission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/** Only owners may create, change or remove other owners. */
export function canAssignRole(actor: WorkspaceRoleName, current: WorkspaceRoleName | null, next: WorkspaceRoleName | null): boolean {
  if (!roleHasPermission(actor, 'members.manage')) return false;
  return actor === 'owner' || (current !== 'owner' && next !== 'owner');
}
