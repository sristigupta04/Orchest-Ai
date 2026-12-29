# OrchestAI Architecture

## Overview

```
Browser (Next.js app, apps/web)
   |  HTTPS/JSON, Authorization: Bearer <JWT>
   v
REST API (Fastify, apps/api)  --->  PostgreSQL (Prisma)
   |                                    ^
   | publish job (persistent)           | state, logs, approvals
   v                                    |
RabbitMQ (exchange + queues)            |
   | consume (manual ack)               |
   v                                    |
Worker (apps/worker)  ------------------+
   |  OrchestrationEngine
   +--> LLM provider (mock | anthropic-compatible)
   +--> Tool registry (web_search -> Tavily)
```

| Package | Responsibility |
| --- | --- |
| `apps/web` | 12 screens, client components, JWT in `localStorage`, polling for active runs/approvals/system status |
| `apps/api` | Auth, projects, agents, tasks, runs, approvals, tools, providers, system status, dashboard; validates with Zod; publishes jobs |
| `apps/worker` | RabbitMQ consumer, orchestration engine, heartbeat, graceful shutdown |
| `packages/shared` | Single source of truth for states, DTO types, Zod schemas, queue contract, providers, tools, redaction, logger |
| `infra/docker` | PostgreSQL and RabbitMQ Compose services |

## Run lifecycle

States (shared everywhere): `queued`, `running`, `awaiting_approval`, `completed`, `failed`, `rejected`, `cancelled`.

```
queued ──► running ──► completed
  │          │  ▲
  │          │  └── awaiting_approval (approve -> running resume job)
  │          ├──► failed
  │          ├──► cancelled
  │          └──► awaiting_approval ──► rejected
  ├──► cancelled
  └──► failed
```

- Terminal states: `completed`, `failed`, `rejected`, `cancelled`.
- Task status mirrors the status of its latest run.
- Transitions are defined in `packages/shared/src/status.ts`.

### Task creation

1. `POST /tasks` validates input, checks project ownership, resolves the agent (explicit, project default, or first enabled agent).
2. In one transaction: creates `Task` (`queued`), `AgentRun` (`queued`, `maxAttempts`), and the first `ExecutionLog`.
3. Publishes `{ runId, kind: "start", attempt: 0 }` to RabbitMQ.
4. If publishing fails, the run and task are marked `failed` and the API returns `503 QUEUE_UNAVAILABLE`.

## Queue design

Constants live in `packages/shared/src/queue.ts`; topology is declared identically by API (`rabbit.ts`) and worker (`topology.ts`).

| Object | Kind | Settings |
| --- | --- | --- |
| `orchestai.exchange` | direct, durable | routing key `runs` |
| `orchestai.runs` | durable queue | bound to exchange; DLX `orchestai.dlx` / `dead` |
| `orchestai.runs.retry` | durable queue | `x-message-ttl = RETRY_DELAY_MS`; DLX back to `orchestai.exchange` / `runs` |
| `orchestai.runs.dead` | durable queue | bound to `orchestai.dlx` / `dead` |

- Messages are published with `persistent: true`; consumer uses manual acknowledgement with `prefetch = WORKER_CONCURRENCY`.
- **Success/awaiting/failed outcome:** message is acked; run state is in PostgreSQL.
- **Retryable error** (`RetryableJobError`, thrown for retryable provider errors): re-published to the retry queue with `attempt + 1` while `attempt + 1 < maxAttempts`; after the TTL it returns to the main queue.
- **Permanent or exhausted error** (`NonRetryableJobError`, unexpected error, malformed JSON): `nack(requeue=false)` sends it to the dead-letter queue; for unexpected errors the engine marks the run failed first.
- Consumer reconnects on unexpected connection close; worker handles `SIGINT`/`SIGTERM` by closing the channel/connection, stopping the heartbeat and disconnecting Prisma.

## Orchestration engine (`apps/worker/src/engine.ts`)

The engine has no RabbitMQ dependency, so it is tested directly.

1. Load run with task and agent; ignore jobs for missing or terminal runs.
2. Check `cancelRequested` before work starts; finalize as `cancelled` if set.
3. Resolve provider (`mock` or `anthropic`); fail the run if unknown or not configured.
4. Load effective tools for the agent from the code registry + `ToolDefinition` overrides (`enabled`, `requiresApproval`).
5. **Plan step (first LLM call)** unless `run.plan` already exists. If no tool calls, store output and complete.
6. **Tool loop** over planned calls:
   - Re-check cancellation and terminal state before each call.
   - Existing `ToolExecution` (matched by `runId + callId`): continue if `succeeded`; fail on `failed`; finalize rejected on `rejected`; cancelled on `cancelled`; fail interrupted `running` executions; for `awaiting_approval` inspect approval: `pending` → stay paused, `rejected` → finalize rejected, `approved` → execute the tool now.
   - New call: unknown/disabled tool → fail; `requiresApproval` → create `ToolExecution` + `ApprovalRequest` + set run/task `awaiting_approval` (no tool call); otherwise execute immediately.
7. **Final LLM call** with tool results, then complete the run and store output (`content`, `provider`, `model`, `usage`, `toolCalls`).

`run.plan` and `callId` make approval resumption deterministic: after approval, the worker does not call the model again for planning and does not re-execute tools that already succeeded.

### Safety invariants

- A tool with `requiresApproval` is never executed before its approval is `approved`.
- A rejection finalizes the run as `rejected`, marks the execution `rejected`, never executes the tool, and publishes no job.
- Duplicate or late jobs are ignored for terminal runs; the tool runs at most once per `runId + callId`.
- Tool failures fail the run immediately (no silent fallback, no fabricated output).

## Providers

`createProvider(name, { env, fetchImpl })`:

- `mock` — deterministic, no network. Requests `web_search` when the task text matches search intent (`Search: ...`, `search for ...`, `look up ...`) and the tool is offered; otherwise answers directly. After a tool result it returns a summary.
- `anthropic` — POST `${ANTHROPIC_BASE_URL}/v1/messages` with `x-api-key` and `anthropic-version: 2023-06-01`; maps `tool_use` / `tool_result` blocks; model per agent (`ANTHROPIC_MODEL` is only a fallback hint). HTTP 429/5xx and network errors are retryable; other 4xx are permanent.

## Tools

- `ToolRegistry` holds executable tools; `ToolDefinition` (DB) holds operator overrides.
- `web_search` calls `${TAVILY_API_URL}/search`. Missing `TAVILY_API_KEY` → `ToolError("TOOL_NOT_CONFIGURED")` before any network call. Invalid input → `TOOL_INVALID_INPUT`. Empty results → `TOOL_EMPTY_RESULT`. HTTP/network errors → `TOOL_PROVIDER_ERROR`.
- Registry is synced to `ToolDefinition` at API startup (`syncToolDefinitions`), preserving overrides.

## Data model (Prisma)

`User` → `Project` → `Task` → `AgentRun` (1..n). `AgentProfile` is workspace-wide and referenced by tasks and runs (`onDelete: Restrict`). `AgentRun` has `ToolExecution` (unique `runId, callId`) and `ApprovalRequest` (1:1 with `ToolExecution` when created for approval), and `ExecutionLog`. `ToolDefinition`, `ProviderSetting`, `WorkerHeartbeat` complete the model. JSON columns store `Project.config`, `Task.input`, `AgentRun.input/output/plan`, tool input/output and log data.

## Security

- Passwords: bcrypt (10 rounds). Tokens: HS256 JWT via `jose`, subject = user id, TTL `AUTH_TOKEN_TTL_SECONDS`. Secrets are read from env; API responses never include hashes or keys.
- Rate limiting: `@fastify/rate-limit` (1000/min global, 20/min on `/auth/login` and `/auth/register`).
- Validation: every body, param and query passes a Zod schema; failures return `400 VALIDATION_ERROR` with issue details.
- Authorization: projects are owned by a user; runs, tasks, approvals and dashboard data are filtered through `project.userId`.
- Redaction: `redactSecrets` / `redactValue` mask env values, credential URLs, bearer tokens, `tvly-` keys and secret-named fields in logs, stored errors and tool output.
- CORS restricted to `WEB_ORIGIN` origins.

## Frontend

Next.js App Router. The `(app)` route group renders `AppShell` (sidebar navigation, user menu, logout) and redirects to `/login` when no token exists. All data pages use the real API, show loading, empty and error states, validate forms with shared Zod schemas, and use confirm dialogs for destructive or irreversible actions (delete, cancel run, approve/reject tool actions). Run details, runs list, approvals and system status poll while active.

## Testing strategy

- Unit tests without infrastructure: shared package (states, schemas, redaction, providers, tool adapter, topology, registry), API auth helpers, worker topology.
- Integration tests with real PostgreSQL (`TEST_DATABASE_URL`): API endpoints through Fastify `inject` with a fake publisher; engine lifecycle Test A (approve) and Test B (reject).
- Integration tests with real RabbitMQ under isolated test topology names: ack, retry, dead-letter, malformed payloads.
