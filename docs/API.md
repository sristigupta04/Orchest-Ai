# OrchestAI REST API

Base URL (local): `http://127.0.0.1:4000`. All requests and responses are JSON.

## Authentication

Obtain a token with `POST /auth/register` or `POST /auth/login`. Send it on every protected route:

```
Authorization: Bearer <token>
```

Tokens are HS256 JWTs signed with `AUTH_SECRET`, valid for `AUTH_TOKEN_TTL_SECONDS` (default 86400). Missing, invalid or expired tokens return `401 UNAUTHORIZED`.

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
- All project-scoped data is filtered by the authenticated user (projects are private; agents and tools are workspace-wide).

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
Returns `201 { token, user }`. The first registered user is `admin`; later users are `member`. Email is trimmed and lower-cased. Duplicate email → `409 EMAIL_IN_USE`.

### `POST /auth/login`
Body: `{ "email": "...", "password": "..." }`
Returns `200 { token, user }`; wrong credentials → `401`.

### `GET /auth/me`
Returns `{ user: { id, email, name, role, createdAt } }`.

## Dashboard

### `GET /dashboard/stats`
Returns counts and recent activity for the signed-in user:

```json
{
  "projects": 1, "agents": 1, "totalRuns": 4,
  "runningTasks": 1, "completedTasks": 1, "failedTasks": 1,
  "awaitingApprovalRuns": 1, "pendingApprovals": 1,
  "recentRuns": [ /* up to 8 run summaries */ ],
  "recentActivity": [ { "id": "...", "runId": "...", "level": "info", "message": "...", "createdAt": "..." } ]
}
```

`runningTasks` counts tasks in `queued`, `running` or `awaiting_approval`.

## Projects

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/projects` | List owned projects (`taskCount`, `runCount`) |
| `POST` | `/projects` | Create; body `{ name, description?, config? }` → `201 { project }` |
| `GET` | `/projects/:id` | `{ project, tasks }` (latest 25 tasks with `agentName`, `latestRun`) |
| `PATCH` | `/projects/:id` | Update `name`, `description` and/or `config` (merged); at least one field required |
| `DELETE` | `/projects/:id` | Deletes the project; active runs are flagged `cancelRequested` first |

`config` (strict object): `{ defaultAgentId?: string | null, maxAttempts?: integer 1..5 }`.
Deleting a project cascades its tasks, runs, logs, executions and approvals.

## Agents

Workspace-wide agent profiles. `provider` is `mock` or `anthropic`. `tools` must be names registered in the code tool registry.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/agents` | List agents (oldest first) |
| `GET` | `/agents/:id` | Get one |
| `POST` | `/agents` | Create; body `{ name (2-80), description?, systemPrompt (1-8000), provider, model (1-120), temperature? (0-2 or null), tools?, enabled? }` → `201 { agent }` |
| `PATCH` | `/agents/:id` | Update any subset; at least one field required |
| `DELETE` | `/agents/:id` | Delete; `409 AGENT_IN_USE` when tasks reference the agent |

Duplicate names → `409 AGENT_NAME_TAKEN`. Unknown tool → `400 UNKNOWN_TOOL`.

## Tasks and runs

### `POST /tasks`
Body:

```json
{
  "projectId": "...",
  "title": "Search AI news",
  "description": "Search: latest AI orchestration news",
  "agentId": "optional; defaults to project.config.defaultAgentId or first enabled agent",
  "input": { "optional": "parameters object" }
}
```

Creates a `Task` and a queued `AgentRun`, writes a log entry and publishes `{ runId, kind: "start", attempt: 0 }`.
Returns `201 { task, run }`. If the queue is unavailable: `503 QUEUE_UNAVAILABLE` and the task/run are marked `failed`.

### `GET /tasks?projectId=&limit=`
List tasks for the user's projects with `projectName`, `agentName`, `latestRun`.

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

### `GET /runs/:id/logs?after=<ISO datetime>`
Returns `{ runId, status, logs }`; `after` returns only newer entries.

### `POST /runs/:id/cancel`
- `awaiting_approval` or `queued`: cancels the run, pending approvals and awaiting tool executions immediately.
- `running`: sets `cancelRequested`; the worker stops at the next safe checkpoint (before the next tool call).
- Terminal runs → `409 RUN_ALREADY_FINISHED`.

Returns `{ run }`.

## Approvals

### `GET /approvals?status=pending|approved|rejected|cancelled|all&limit=`
Default `status=pending`, newest first, scoped to the user's runs. Each item includes `run` (with `taskTitle`, `projectName`, `agentName`).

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
- **No job is published.** Returns `{ approval }`.

## Tools

### `GET /tools`
Returns `{ tools: [ { name, description, inputSchema, permissions, requiresApproval, enabled, configured, missingConfig } ] }`.
`configured` reflects the current environment; for `web_search` it is `false` with `missingConfig: ["TAVILY_API_KEY"]` when the key is unset.

### `PATCH /tools/:name`
Body: `{ "enabled"?: boolean, "requiresApproval"?: boolean }` (at least one). Updates the database override; the code registry still supplies the implementation. Returns `{ tool }`. Unknown tool → `404`.

## Providers

### `GET /providers`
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
