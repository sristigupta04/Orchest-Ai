# Database schema

PostgreSQL through Prisma. The exact definition with all columns is [`schema.prisma`](../apps/api/prisma/schema.prisma). This page says what each table is for.

Deleting a workspace deletes everything in it.

## Accounts and workspaces

| Table | Belongs to | Purpose |
| --- | --- | --- |
| `User` | - | A person. `sessionVersion` ends all older sessions when it goes up |
| `Workspace` | - | Owns everything below. `personal` or `team`. Holds the budget, retention times and website rules |
| `WorkspaceMember` | `User`, `Workspace` | Person and role in a workspace |
| `WorkspaceInvitation` | `Workspace` | Open invitation. Only a hash of the code is saved |
| `AuditEvent` | `Workspace` | Who changed what, and every tool call. Without inputs and results |

## Work

| Table | Belongs to | Purpose |
| --- | --- | --- |
| `Project` | `User`, `Workspace` | Groups tasks, documents and notes |
| `Task` | `AgentProfile`, `Conversation`, `Project` | What a person asked for. Mirrors the status of its latest run |
| `AgentRun` | `AgentProfile`, `AgentRun`, `Project`, `SkillVersion`, `Task`, `Workflow` | One try of a task. `kind` is `agent`, `team`, `workflow`, or `llm`, `tool` or `approval` for a step of a workflow. Steps are runs with a `parentRunId`. `lease…` says which worker has it |
| `ExecutionLog` | `AgentRun` | What happened in a run, in order |
| `ToolExecution` | `AgentRun` | One tool call with input, output and status. Unique per run and call, so it cannot run twice |
| `ApprovalRequest` | `AgentRun`, `ToolExecution`, `User` | A question to a person: a tool call, a team plan or a workflow step |
| `RunFile` | `AgentRun` | Screenshots and files of a run |
| `ExecutionPlan` | `AgentRun` | The plan of a team run |
| `PlanStep` | `AgentRun`, `ExecutionPlan` | One step of the plan, its agent and its child run |

## Agents and skills

| Table | Belongs to | Purpose |
| --- | --- | --- |
| `AgentProfile` | `Workspace` | Instructions, model, fallbacks and tools. Without a workspace it is built-in |
| `Skill` | `Workspace` | Reusable instructions |
| `SkillVersion` | `Skill` | One version. Never changes |
| `AgentSkill` | `AgentProfile`, `Skill` | Which agent uses which skill, newest or fixed version |

## Workflows

| Table | Belongs to | Purpose |
| --- | --- | --- |
| `Workflow` | `Project`, `Workspace` | The draft, the schedule and the webhook secret (encrypted) |
| `WorkflowVersion` | `Workflow` | A published version. Never changes |
| `WorkflowRun` | `AgentRun` | The copy of the definition that this run uses. `dedupeKey` stops double starts |
| `WorkflowStep` | `AgentRun`, `WorkflowRun` | State of one step in one run |
| `ApiKey` | `Workspace` | A key for one host, for the API step (encrypted) |

## Chat and notifications

| Table | Belongs to | Purpose |
| --- | --- | --- |
| `Conversation` | `AgentProfile`, `Project`, `User`, `Workspace` | A private chat with one agent. Its messages are tasks |
| `Notification` | `User`, `Workspace` | One message for one person. Unique per `key` |

## Memory and knowledge

| Table | Belongs to | Purpose |
| --- | --- | --- |
| `Memory` | `AgentProfile`, `Project`, `User`, `Workspace` | A short note about a person, project, agent or workspace. Counts when `status` is `active` |
| `KnowledgeDocument` | `Project`, `Workspace` | A file or web page |
| `KnowledgeChunk` | `KnowledgeDocument` | One passage with its vector (`embedding`) and one bit per dimension for fast search |

## Tools and connections

| Table | Belongs to | Purpose |
| --- | --- | --- |
| `ToolDefinition` | - | A built-in tool and the rules of the platform admin |
| `WorkspaceToolPolicy` | `Workspace` | Stricter rules of one workspace |
| `McpServer` | `User`, `Workspace` | A connected MCP server. Secrets are encrypted |
| `McpTool` | `McpServer` | A tool of that server. `readOnly` is set by an admin, `claimsReadOnly` by the server |
| `PluginInstallation` | `Workspace` | A plugin in a workspace. Keys are encrypted |
| `IntegrationSignIn` | `User` | A sign-in at another service that is in progress. Valid for 10 minutes |
| `GitHubConnection` | `User` | GitHub tokens of a person (encrypted) |
| `GitHubRepoSelection` | `User` | The repository that a person chose |
| `GitHubOAuthState` | `User` | A GitHub sign-in that is in progress |

## Models and usage

| Table | Belongs to | Purpose |
| --- | --- | --- |
| `AiProviderConnection` | `User` | The AI key of a person (encrypted) |
| `ProviderSetting` | - | The list of providers |
| `ModelRoute` | `Workspace` | Which models to try for a kind of task |
| `ModelPrice` | `Workspace` | Prices that an admin typed in, for estimates |
| `UsageRecord` | `Workspace` | One model call: tokens, time, reported and estimated cost in separate columns |
| `UsageLimit` | `Workspace` | Monthly limit for one provider or one member |

## Operation

| Table | Belongs to | Purpose |
| --- | --- | --- |
| `WorkerHeartbeat` | - | Last sign of life of each worker |

## States

- Run and task: `queued`, `running`, `awaiting_approval`, `completed`, `failed`, `rejected`, `cancelled`
- Approval: `pending`, `approved`, `rejected`, `cancelled`
- Tool call: `awaiting_approval`, `running`, `succeeded`, `failed`, `rejected`, `cancelled`
- Step of a team plan: `pending`, `running`, `completed`, `failed`, `skipped`

## Rules

- Secrets are in columns that end with `Ciphertext`, encrypted with AES-256-GCM and `CONNECTION_ENCRYPTION_KEY`.
- Passwords are bcrypt hashes. Codes of invitations and sign-ins are saved as hashes.
- Versions of skills and workflows, and usage records, are never changed after they are written.
- Usage records have no link to runs in the database, so they stay when a run is deleted.

## Migrations

They are in `apps/api/prisma/migrations` and run in the order of their names. [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md#database-migrations) says what each one does.

```bash
npm run db:migrate:dev -- --name <change>
```

creates a new one in development, and `npm run db:migrate` applies all of them. Never edit a migration that is already on another computer or server.
