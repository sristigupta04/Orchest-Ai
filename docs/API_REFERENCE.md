# OrchestAI REST API

Base URL (local): `http://127.0.0.1:4000`. All requests and responses are JSON.

## Authentication

Obtain a token with `POST /auth/register` or `POST /auth/login`. Send it on every protected route:

```
Authorization: Bearer <token>
```

Tokens are HS256 JWTs signed with `AUTH_SECRET`, valid for `AUTH_TOKEN_TTL_SECONDS` (default 86400). Missing, invalid or expired tokens return `401 UNAUTHORIZED`.

## Workspaces

Send `X-Workspace-Id: <id>` to choose the workspace for lists and for creating things. Without it the API uses your personal workspace. Requests for one item (for example `/runs/:id`) use the workspace that owns the item.

Not a member → `404`. Role too low → `403 FORBIDDEN`.

Rate limits: 1000 requests/minute per client globally; 20/minute on `/auth/login` and `/auth/register`. Exceeding a limit returns `429 RATE_LIMITED`.

## Error format

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": { "issues": [{ "path": "title", "message": "Title is required" }] }
  }
}
```

| HTTP | Typical codes |
| --- | --- |
| 400 | `VALIDATION_ERROR`, `AGENT_REQUIRED`, `AGENT_DISABLED`, `UNKNOWN_TOOL` |
| 401 | `UNAUTHORIZED` |
| 404 | `NOT_FOUND`, `ROUTE_NOT_FOUND` |
| 409 | `EMAIL_IN_USE`, `APPROVAL_ALREADY_DECIDED`, `RUN_NOT_AWAITING_APPROVAL`, `RUN_ALREADY_FINISHED`, `AGENT_NAME_TAKEN`, `AGENT_IN_USE`, `CONFLICT`, `CONSTRAINT_VIOLATION` |
| 429 | `RATE_LIMITED` |
| 503 | `QUEUE_UNAVAILABLE` |
| 500 | `INTERNAL_ERROR`, `DATABASE_ERROR` |

## Conventions

- Lists return an object with a named array (`{ projects: [] }`, `{ agents: [] }`, `{ tasks: [] }`, `{ runs: [] }`, `{ approvals: [] }`, `{ tools: [] }`).
- Single resources return an object (`{ project }`, `{ agent }`, `{ task }`, `{ run }`, `{ approval }`, `{ tool }`, `{ user }`).
- Run states: `queued`, `running`, `awaiting_approval`, `completed`, `failed`, `rejected`, `cancelled`.
- Approval states: `pending`, `approved`, `rejected`, `cancelled`.
- Tool execution states: `awaiting_approval`, `running`, `succeeded`, `failed`, `rejected`, `cancelled`.
- All data is limited to workspaces you belong to.

---

## Health

### `GET /health`
Public liveness check.

```json
{ "status": "ok", "service": "orchestai-api", "version": "0.1.0", "uptimeSeconds": 12, "timestamp": "..." }
```

### `GET /health/ready`
Checks PostgreSQL and RabbitMQ. Returns `200` when both are OK, otherwise `503`.

```json
{
  "status": "ready",
  "checks": {
    "database": { "ok": true, "detail": "PostgreSQL is reachable" },
    "queue": { "ok": true, "detail": "Queue \"orchestai.runs\" is reachable" }
  },
  "timestamp": "..."
}
```

## Auth

### `POST /auth/register`
Body: `{ "name": "Ada Lovelace", "email": "ada@example.com", "password": "at-least-8-chars" }`
Optional: `inviteToken` from an invitation link.
Returns `201 { token, user }`. The first registered user is `admin`; later users are `member`. With `ALLOW_SIGN_UP=false`, everyone after the first needs a valid invitation for that email, otherwise `403`. Email is trimmed and lower-cased. Duplicate email → `409 EMAIL_IN_USE`.

### `POST /auth/login`
Body: `{ "email": "...", "password": "..." }`
Returns `200 { token, user }`; wrong credentials → `401`.

### `GET /auth/options`
Public. Returns `{ firstAccount, openSignUp, demoAccount }` for the sign-in page.

### `POST /auth/password`
Body: `{ "currentPassword": "...", "newPassword": "..." }`. Ends all other sessions and returns a new `{ token, user }`.

### `POST /auth/end-other-sessions`
Ends all other sessions and returns a new `{ token, user }`.

### `GET /auth/me`
Returns `{ user: { id, email, name, role, createdAt } }`.

## Workspace routes

| Method | Path | Role | Description |
| --- | --- | --- | --- |
| `GET` | `/workspaces` | - | Your workspaces with `role` and `permissions` |
| `POST` | `/workspaces` | - | Create a team workspace: `{ name }` |
| `PATCH` | `/workspaces/:id` | admin | Rename |
| `DELETE` | `/workspaces/:id` | owner | Delete with all content. Not for personal workspaces |
| `GET` | `/workspaces/:id/members` | viewer | Members. Managers also see open invitations |
| `PATCH` | `/workspaces/:id/members/:userId` | admin | `{ role }`. `409 LAST_OWNER` protects the last owner |
| `DELETE` | `/workspaces/:id/members/:userId` | admin, or yourself | Remove or leave |
| `POST` | `/workspaces/:id/invitations` | admin | `{ email, role }` → `201 { invitation, token }`. The token is returned once |
| `DELETE` | `/workspaces/:id/invitations/:invitationId` | admin | Revoke |
| `POST` | `/invitations/accept` | - | `{ token }`. Your account email must match |
| `GET` | `/workspaces/:id/web-access` | viewer | Sites that agents may open |
| `PUT` | `/workspaces/:id/web-access` | admin | `{ allowedDomains, blockedDomains }`. Empty lists mean every public site |
| `GET` | `/workspaces/:id/audit?limit=&kind=&before=` | admin | `{ events, more }`, newest first, up to 200. `kind` is `changes` (default), `permissions` or `tool_calls`. `before` is the ID of the last event you have |
| `GET`, `PUT` | `/workspaces/:id/retention` | owner | `{ runDays, auditDays }`, 7 to 3650. `null` keeps everything. `GET` with both as query also returns in `expired` how much would be deleted |

## Models and usage

| Method | Path | Role | Description |
| --- | --- | --- | --- |
| `GET` | `/models` | viewer | Routes, prices, budget and this month's totals |
| `PUT` | `/models/routes` | admin | `{ routes: [{ taskClass, choices: [{ provider, model }] }] }`. Replaces all routes |
| `PUT` | `/models/prices` | admin | `{ prices: [{ provider, model, inputUsdPerMillion, outputUsdPerMillion }] }`. Replaces all prices |
| `PUT` | `/models/budget` | admin | `{ monthlyTokenLimit, monthlyCostLimitUsd }`. `null` means no limit |
| `GET` | `/usage?days=` | viewer | 1 to 90 days. `total`, `daily`, `limits`, `cloudflareToday` and `groups` by `model`, `provider`, `agent`, `project`, `workflow`, `purpose` and `member`. Viewers and members see only themselves under `member`. A cost of `null` means unknown |
| `PUT` | `/models/limits` | admin | `{ limits: [{ kind: "provider" \| "member", target, tokenLimit, costLimitUsd }] }` replaces all limits. They count per calendar month in UTC |

`taskClass`: `general`, `coding`, `research`, `writing`, `analysis`.

## AI connections

These belong to you, not to a workspace.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/ai-connections` | Your connections, and `shared`: whether the server's Cloudflare account is ready. Only the last four characters of a key are returned |
| `POST` | `/ai-connections` | `{ provider, apiKey, baseUrl?, accountId? }`. Replaces an existing one. `custom` needs `baseUrl`. `cloudflare` needs `accountId` |
| `POST` | `/ai-connections/shared/test` | Platform admin. Tests the server's Cloudflare account |
| `POST` | `/ai-connections/:id/test` | Checks the key and saves the model list |
| `DELETE` | `/ai-connections/:id` | Delete |

## Dashboard

### `GET /dashboard/stats`
Returns counts and recent activity for the workspace:

```json
{
  "projects": 1, "agents": 1, "totalRuns": 4,
  "runningTasks": 1, "completedTasks": 1, "failedTasks": 1,
  "awaitingApprovalRuns": 1, "pendingApprovals": 1,
  "recentRuns": [ /* up to 8 run summaries */ ],
  "recentActivity": [ { "id": "...", "runId": "...", "level": "info", "message": "...", "createdAt": "..." } ],
  "daily": [ { "day": "2027-01-01", "completed": 3, "failed": 1 } ],
  "setup": { "model": true, "agent": false, "task": true, "document": false, "workflow": false }
}
```

`daily` has the last 14 days in UTC. `setup` shows which first steps the workspace has done. Chats are not counted. `runningTasks` counts tasks in `queued`, `running` or `awaiting_approval`.

## Projects

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/projects` | List projects in the workspace (`taskCount`, `runCount`) |
| `POST` | `/projects` | Create; body `{ name, description?, config? }` → `201 { project }` |
| `GET` | `/projects/:id` | `{ project, tasks }` (latest 25 tasks with `agentName`, `latestRun`) |
| `PATCH` | `/projects/:id` | Update `name`, `description` and/or `config` (merged); at least one field required |
| `DELETE` | `/projects/:id` | Deletes the project; active runs are flagged `cancelRequested` first |

`config` (strict object): `{ defaultAgentId?: string | null, maxAttempts?: integer 1..5 }`.
Deleting a project cascades its tasks, runs, logs, executions and approvals.

## Agents

The workspace's agents and the built-in agents (`workspaceId: null`, writable only by the platform admin). `provider` is `auto`, `mock`, `cloudflare`, `anthropic`, `openai`, `gemini`, `openrouter` or `custom`. `fallbacks` is a list of up to three `{ provider, model }`. `tools` must be names registered in the code tool registry.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/agents` | List agents (oldest first) |
| `GET` | `/agents/:id` | Get one |
| `POST` | `/agents` | Create; body `{ name (2-80), description?, systemPrompt (1-8000), provider, model (1-120), temperature? (0-2 or null), tools?, enabled? }` → `201 { agent }` |
| `PATCH` | `/agents/:id` | Update any subset; at least one field required |
| `DELETE` | `/agents/:id` | Delete; `409 AGENT_IN_USE` when tasks reference the agent |

Duplicate names → `409 AGENT_NAME_TAKEN`. Unknown tool → `400 UNKNOWN_TOOL`.

`skills: [{ skillId, version }]` gives skills to an agent. `version: null` means always the newest. The agent must have the tools of each skill (`400 SKILL_TOOLS_MISSING`).

## Skills

| Method | Path | Role | Description |
| --- | --- | --- | --- |
| `GET` | `/skills`, `/skills/:id` | viewer | Shared skills and your own private ones. One skill includes `versions` and `agents` |
| `POST` | `/skills` | member | `{ name, description, instructions, tools?, inputContract?, outputContract?, compatibility?, visibility?, enabled? }` |
| `POST` | `/skills/import` | member | `{ content }`, the text of a `SKILL.md` file. Returns `{ skill, warnings }`. Starts private and off |
| `POST` | `/skills/:id/versions` | member | New content plus `baseVersion`. `409 SKILL_CHANGED` if someone saved a newer version |
| `PATCH` | `/skills/:id` | member | `name`, `visibility`, `enabled` |
| `DELETE` | `/skills/:id` | member | `409 SKILL_IN_USE` while an agent uses it |
| `GET` | `/skills/:id/export?version=` | viewer | `{ fileName, content }` |

To test a skill, add `testSkill: { skillId, version }` to `POST /tasks`.

## Tasks and runs

### `POST /tasks`
Body:

```json
{
  "projectId": "...",
  "title": "Search AI news",
  "description": "Search: latest AI orchestration news",
  "agentId": "optional; defaults to project.config.defaultAgentId or first enabled agent",
  "input": { "optional": "parameters object" },
  "mode": "single (default) or team",
  "teamAgentIds": ["optional; agents the plan may use"]
}
```

Creates a `Task` and a queued `AgentRun`, writes a log entry and publishes `{ runId, kind: "start", attempt: 0 }`.
Returns `201 { task, run }`. If the queue is unavailable: `503 QUEUE_UNAVAILABLE` and the task/run are marked `failed`.

### `GET /tasks?projectId=&status=&q=&limit=`
List tasks with `projectName`, `agentName`, `latestRun`. `q` searches the title and the instructions.

### `POST /tasks/:id/runs`
Runs a finished task again with the same input. Needs the member role. Returns `201 { run }`. `409 TASK_ACTIVE` while it is still running, `409 TASK_OF_WORKFLOW` for runs of workflows.

### `GET /tasks/:id`
`{ task }` with `projectName`, `agentName`, `runs` array.

### `GET /runs?status=&projectId=&limit=`
List run summaries (newest first). `limit` 1..100 (default 25). `status` is one of the run states or `all`.

### `GET /runs/:id`
Full run details:

```json
{
  "run": {
    "id": "...", "status": "awaiting_approval", "attempt": 0, "maxAttempts": 3,
    "taskTitle": "...", "projectName": "...", "agentName": "...",
    "agent": { "id": "...", "name": "...", "provider": "mock", "model": "mock-orchestrator" },
    "input": {}, "output": null, "error": null,
    "queuedAt": "...", "startedAt": "...", "finishedAt": null,
    "logs": [ { "id": "...", "level": "info", "message": "...", "data": {}, "createdAt": "..." } ],
    "toolExecutions": [ { "id": "...", "toolName": "web_search", "status": "awaiting_approval", "input": {}, "output": null, "approval": { } } ],
    "approvals": [ { "id": "...", "toolName": "web_search", "status": "pending", "toolInput": {}, "reason": "..." } ]
  }
}
```

The response also has `modelUsage`, `parentRun`, `planStep`, and for team runs `teamPlan` with `steps`. Lists do not include the steps of team runs.

### `GET /runs/:id/files/:fileId`
A file that a tool made, such as a screenshot. The run lists them as `files`.

### `GET /runs/:id/logs?after=<ISO datetime>`
Returns `{ runId, status, logs }`; `after` returns only newer entries.

### `POST /runs/:id/cancel`
- `awaiting_approval` or `queued`: cancels the run, pending approvals and awaiting tool executions immediately.
- `running`: sets `cancelRequested`; the worker stops at the next safe checkpoint (before the next tool call).
- Terminal runs → `409 RUN_ALREADY_FINISHED`.
- A step of a team run → `409 STEP_OF_TEAM_RUN`. Cancel the team run instead.

Returns `{ run }`.

## Approvals

### `GET /approvals?status=pending|approved|rejected|cancelled|all&limit=`
Default `status=pending`, newest first, scoped to the workspace. Deciding needs the approver, admin or owner role. A team plan has `toolName: "team_plan"`. Each item includes `run` (with `taskTitle`, `projectName`, `agentName`).

### `GET /approvals/:id`
Returns `{ approval }`.

### `POST /approvals/:id/approve`
Body: `{ "note": "optional, max 2000" }`.

- Only a `pending` approval of a run in `awaiting_approval` or `running` can be approved (`409 APPROVAL_ALREADY_DECIDED`, `409 RUN_NOT_AWAITING_APPROVAL`).
- Marks the approval `approved`, the run `running`, logs the decision, and publishes `{ runId, kind: "resume", approvalId, attempt: 0 }`.
- If publishing fails, the decision is rolled back and the API returns `503 QUEUE_UNAVAILABLE`.
- Returns `{ approval }`.

### `POST /approvals/:id/reject`
Body: `{ "note": "optional" }`.

- Marks the approval `rejected`, the tool execution `rejected` (tool not executed), the run and task `rejected`, and writes a log entry.
- The rejected run gets no job. If it is a step, its team run is woken. Returns `{ approval }`.

## Tools

### `GET /tools`
Returns `{ tools: [ { name, description, inputSchema, permissions, requiresApproval, enabled, maxPerHour, usedLastHour, version, owner, access, timeoutMs, platform, policy, configured, missingConfig } ] }`. `access` is `read` or `write`. `source` is `null` for built-in tools, otherwise `{ kind: "plugin" | "mcp", name, personal }`.
`configured` reflects the current environment; for `web_search` it is `false` with `missingConfig: ["TAVILY_API_KEY"]` when the key is unset.

### `PATCH /tools/:name`
Platform admin only. Body: `{ "enabled"?: boolean, "requiresApproval"?: boolean, "maxPerHour"?: 1-10000 or null }` (at least one). `null` restores the default of the tool. Turning approval off for a `write` tool → `400 APPROVAL_REQUIRED`. Updates the database override; the code registry still supplies the implementation. Returns `{ tool }`. Unknown tool → `404`.

### `PATCH /tools/:name/policy`
Workspace admin. Body: `{ "blocked"?: boolean, "requireApproval"?: boolean, "maxPerHour"?: 1-10000 or null }`. Can only make the platform rules stricter.

### `POST /tools/:name/try`
Runs one plugin or MCP tool now. Body: `{ "input": {...} }`. Write tools need the permission to decide approvals. Returns `{ output, summary }`. Recorded in the audit trail.

## MCP servers and plugins

| Route | Who | Does |
| --- | --- | --- |
| `GET /mcp/servers` | Everyone | `{ servers, localServers, redirectUrl }`. Secrets are never returned. Personal servers only for their owner |
| `POST /mcp/servers` | Admin, or members for `scope: "personal"` | `{ name, slug, scope, transport: "http" \| "local", url?, localKey?, auth? }` |
| `PATCH`, `DELETE /mcp/servers/:id` | Admin or owner of the server | Change `name`, `enabled` or `auth`; delete |
| `POST /mcp/servers/:id/connect` | Same | Reads tools and resources. Returns `{ server, authorizationUrl }`. Open the address if it is not null |
| `POST /mcp/servers/:id/disconnect` | Same | Ends the connection and deletes the saved sign-in |
| `PATCH /mcp/servers/:id/tools/:toolId` | Admin | `{ "readOnly": boolean }` |
| `GET /plugins` | Everyone | Plugins with their state and last calls |
| `PUT /plugins/:id` | Admin | `{ "config": {...} }`. Saved only if the service accepts it |
| `PATCH`, `DELETE /plugins/:id` | Admin | `{ enabled?, acceptVersion? }`; delete |
| `POST /plugins/:id/check` | Admin | Checks the connection now |
| `POST /plugins/:id/sign-in` | Admin | Returns `{ authorizationUrl }` |
| `POST /integrations/callback` | The person who started the sign-in | `{ state, code }` |

## Workflows

| Method | Path | Needs | Notes |
| --- | --- | --- | --- |
| `GET` | `/workflow-templates` | signed in | The 12 templates |
| `GET`, `POST` | `/workflows` | viewer, member | `POST` takes `{ projectId, name, templateId? }` |
| `GET`, `PATCH`, `DELETE` | `/workflows/:id` | viewer, member | `PATCH` needs the last `revision`. `409 WORKFLOW_CHANGED` when someone else saved first |
| `POST` | `/workflows/:id/duplicate` | member | |
| `POST` | `/workflows/:id/publish` | member | `{ revision }`. `WORKFLOW_INCOMPLETE` lists what is missing |
| `GET` | `/workflows/:id/versions/:version` | viewer | |
| `POST` | `/workflows/:id/versions/:version/restore` | member | Copies the version into the draft |
| `PUT` | `/workflows/:id/active` | member | `{ active }` turns the schedule or webhook on or off |
| `GET`, `POST` | `/workflows/:id/runs` | viewer, member | `POST` takes `{ input, draft? }`. `draft: true` tests the draft |
| `POST` | `/runs/:id/retry` | member | Continues a failed workflow run at the steps that failed |
| `POST` | `/workflows/:id/webhook-secret` | member | Makes a new secret and shows it once |
| `GET`, `POST`, `DELETE` | `/api-keys`, `/api-keys/:id` | viewer, admin | Keys for the "API" step. The value is never returned |

### `POST /hooks/workflows/:id`
Starts a published workflow without signing in. The JSON body has the fields of the first step. Send two headers:

- `x-orchestai-timestamp`: the time in seconds, at most 5 minutes off.
- `x-orchestai-signature`: `sha256=` and the HMAC-SHA256 of `<timestamp>.<body>` with the secret, in hex.

Returns `202 { runId }`. The same signature again returns `200` with the first run and `duplicate: true`. Limit: 60 per minute for each address.

## Chat

A chat belongs to one person. For everybody else it does not exist (`404`).

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/conversations` | Your newest 100 chats in this workspace |
| `POST` | `/conversations` | `{ agentId, message, projectId? }` returns `{ conversation, runId }` |
| `GET` | `/conversations/:id` | The newest 100 messages. Each has its run with status, answer, tools, files and open approvals |
| `POST` | `/conversations/:id/messages` | `{ message }`. `409 CHAT_BUSY` while the agent answers. Stop it with `POST /runs/:id/cancel` |
| `PATCH` | `/conversations/:id` | `{ title?, agentId? }` |
| `DELETE` | `/conversations/:id` | Also deletes its runs, files and logs |

## Notifications and logs

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/notifications?limit=` | `{ unread, notifications }` from all your workspaces |
| `POST` | `/notifications/read` | `{ ids? }`. Without ids, all of them |
| `GET` | `/logs?level=&q=&projectId=&before=&limit=` | The log of all runs in the workspace, newest first. `before` is the id of the last entry you have |

## Memory and knowledge

| Method | Path | Needs | Notes |
| --- | --- | --- | --- |
| `GET` | `/memories?scope=&status=` | viewer | Notes about a person appear only for that person |
| `POST` | `/memories` | depends on `scope` | `{ scope, content, projectId?, agentId?, expiresAt? }`. `user`: anyone. `project` and `agent`: member. `workspace`: admin |
| `PATCH` | `/memories/:id` | as above | `{ content?, expiresAt?, accept? }`. `accept: true` keeps a note that an agent suggested |
| `DELETE` | `/memories/:id` | as above | |
| `GET` | `/knowledge/documents` | viewer | |
| `POST` | `/knowledge/documents` | member | `{ name?, tags?, projectId? }` and one of `text`, `url` or `file: { mimeType, base64 }`. Up to 8 MB. Words can be searched at once, `status: "ready"` means that search by meaning works too |
| `GET` | `/knowledge/documents/:id` | viewer | With the first 200 passages |
| `PATCH` | `/knowledge/documents/:id` | member | `{ name?, tags?, projectId? }` |
| `DELETE` | `/knowledge/documents/:id` | member | Members can delete only their own documents |
| `POST` | `/knowledge/search` | viewer | `{ query, projectId?, tags?, documentId?, limit? }` returns `{ hits, byMeaning }` |

## Providers

### `GET /providers`
Environment settings from V1. Runs use AI connections, not these.

```json
{
  "providers": [
    { "name": "mock", "label": "...", "configured": true, "baseUrl": null, "defaultModel": "mock-orchestrator", "missing": [], "notes": "..." },
    { "name": "anthropic", "label": "...", "configured": false, "baseUrl": "https://api.anthropic.com", "defaultModel": null, "missing": ["ANTHROPIC_API_KEY"], "notes": "..." }
  ],
  "activeRuntimeProvider": "mock",
  "settings": [ { "provider": "mock", "label": "...", "baseUrl": null, "model": "mock-orchestrator", "apiKeyEnv": null, "enabled": true, "isDefault": true, "notes": "..." } ]
}
```
Secrets are never returned; only variable names in `missing` / `apiKeyEnv`.

## System status

### `GET /system/services`
Returns `{ checkedAt, services }` with entries for:

- `postgresql` — `ok` or `down`, with `latencyMs`.
- `rabbitmq` — `ok` or `down`, with `meta.messages` and `meta.consumers`.
- `worker` — `ok` when the newest heartbeat is fresh, `degraded` when stale, `down` when no heartbeat exists; `meta.lastSeenAt`, `status`, `processedJobs`, `failedJobs`.
- `llm-provider` — state of `LLM_PROVIDER`; `not_configured` when its credentials are missing.
