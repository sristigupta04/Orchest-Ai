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
   +--> ModelGateway --> AI providers
   +--> Team runner (team runs)
   +--> Tool registry (web_search -> Tavily)
```

| Package | Responsibility |
| --- | --- |
| `apps/web` | Client components, JWT in `localStorage`, polling for active runs/approvals/system status |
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
3. Take the run's lease (60 s, renewed every 20 s). If another worker holds it, the job waits in the retry queue without using up an attempt. Runs with `kind = team` go to the team runner.
4. Ask the tool gateway which tools to offer to the model.
5. **Plan step (first LLM call)** unless `run.plan` already exists. If no tool calls, store output and complete.
6. **Tool loop** over planned calls:
   - Re-check cancellation and terminal state before each call.
   - Existing `ToolExecution` (matched by `runId + callId`): continue if `succeeded`; on `failed`, continue when the agent can adjust (see Tool gateway), otherwise fail; finalize rejected on `rejected`; cancelled on `cancelled`; fail interrupted `running` executions; for `awaiting_approval` inspect approval: `pending` → stay paused, `rejected` → finalize rejected, `approved` → check the rules again, then execute the approved input.
   - New call: the gateway checks it. Not allowed → fail. `requiresApproval` → create `ToolExecution` + `ApprovalRequest` + set run/task `awaiting_approval` (no tool call); otherwise execute immediately.
7. **Final LLM call** with tool results, then complete the run and store output (`content`, `provider`, `model`, `usage`, `toolCalls`).

`run.plan` and `callId` make approval resumption deterministic: after approval, the worker does not call the model again for planning and does not re-execute tools that already succeeded.

### Safety invariants

- A tool with `requiresApproval` is never executed before its approval is `approved`.
- A rejection finalizes the run as `rejected`, marks the execution `rejected`, never executes the tool, and publishes no job.
- One worker at a time processes a run.
- Duplicate or late jobs are ignored for terminal runs; the tool runs at most once per `runId + callId`.
- Tool failures fail the run (no silent fallback, no fabricated output). Exceptions: invalid input and a reached hourly limit are reported to the agent, which can adjust.

## Model gateway (`apps/worker/src/gateway.ts`)

Each model call goes through `ModelGateway.complete`:

1. Stop if the workspace has reached its monthly token or cost limit.
2. Make the list of models to try. An agent with a fixed provider uses its model, then its fallbacks. An agent set to `auto` uses the workspace route for the kind of task, then the `general` route. Without any route it uses the default Cloudflare model.
3. Move a provider to the end if its last three calls in five minutes all failed.
4. Try each model in order, with the keys of the person who started the run. For Cloudflare, the server's shared account is used when that person has not connected their own.
5. Add today's date to the instructions. Models do not know it and otherwise assume an old year.
6. Save a `UsageRecord` for each call, including failed ones. Reported and estimated cost are separate columns. Then warn at 80% and 100% of each limit, once a month.

The mock provider is used only when an agent is set to it.

## Team runs (`apps/worker/src/team.ts`)

```
team run:  plan ──► approval ──► start ready steps ──► all done ──► summary ──► completed
                                     ▲        │
                                     └────────┘ a step ends and wakes the team run
```

- The plan is JSON, checked for size, known agents and circular dependencies. The planner gets one chance to correct it.
- Each step is a child `AgentRun` (`parentRunId`), so logs, leases, approvals, limits and usage work as for any run. At most three run at once.
- A step receives its own instructions and the results of the steps it depends on, marked as data.
- `advanceTeamRun` decides everything from the database, so duplicate jobs and restarts are safe. Every minute the worker wakes team runs that have been quiet for two minutes, in case a job was lost.
- If a step fails, the steps that need it are skipped, the others finish, and the run ends as failed.
- At the end, the lead agent checks the results. If the last step used all others, the lead first compares its facts with the other results and may only approve it or name a problem. An approved result is returned word for word, with its format and sources. After a named problem, the lead corrects it in a second call.
- Without such a step, the lead writes the answer, or picks one result that is already complete.
- Steps never change the task's status. Only the team run does.

## Providers

`createProvider(name, { env, fetchImpl })`:

- `mock` — deterministic, no network. Requests `web_search` when the task text matches search intent (`Search: ...`, `search for ...`, `look up ...`) and the tool is offered; otherwise answers directly. After a tool result it returns a summary.
- `anthropic`: Messages API, including gateways with the same format.
- `cloudflare`, `openai`, `gemini`, `openrouter`, `custom`: OpenAI-compatible chat completions. `packages/shared/src/catalog.ts` lists the base URLs.

HTTP 429, 5xx and network errors are retryable. Other 4xx errors are permanent.

## Tool gateway (`apps/worker/src/tool-gateway.ts`)

Every tool call goes through `ToolGateway`. It reads the rules from the database for each call, so changes also apply to runs in progress.

Before a call (and again after approval):

1. The tool exists and is still on the agent's list → otherwise `TOOL_NOT_ALLOWED`.
2. The platform and the workspace allow it → `TOOL_DISABLED`.
3. The person who started the run may still create tasks in the workspace → `TOOL_NOT_PERMITTED`.
4. The tool version is the one that was approved → `TOOL_CHANGED`.
5. The input is valid → `TOOL_INVALID_INPUT`. This happens before anyone is asked for approval. The checked input is stored with the approval, and exactly that input runs.
6. The workspace is below its calls per hour → `TOOL_RATE_LIMITED`. Starting a call counts it under a database lock, so parallel workers cannot pass the limit together.

During and after a call:

- The gateway stops waiting after the tool's `timeoutMs` → `TOOL_TIMEOUT`.
- The result must match the tool's output schema → `TOOL_INVALID_OUTPUT`, and stay below 1,000,000 characters → `TOOL_OUTPUT_TOO_LARGE`. Secrets are removed.
- Each call writes an audit event (`tool_call.succeeded`, `.failed` or `.refused`) without the input or result.

Each tool declares `access`. A `write` tool changes something outside OrchestAI. It always needs approval, whatever the rules say, and is never repeated automatically. `effectiveToolRules` in the shared package combines tool, platform and workspace rules for both the API and the worker.

## Integrations (`packages/shared/src/integrations.ts`)

- `integrationTools` turns enabled plugins and connected MCP servers into normal `OrchestTool` objects, for the API (lists) and the worker (calls). Secrets are opened only when a tool runs.
- The name of an MCP tool is `mcp_<short name of the server>_<tool>`. Its version is a hash of description and input schema.
- `checkIntegrations` runs in the worker every minute and checks up to ten connections that are older than an hour.

## Skills (`apps/worker/src/skills.ts`)

- The system prompt lists the name and description of each skill. The agent calls `use_skill` to load the full text, so unused skills cost few tokens.
- Each edit creates a `SkillVersion` that never changes. An agent uses the newest version or a fixed one. The run records which version it loaded.
- `use_skill` does not go through the tool gateway, because it only reads text that the workspace wrote.
- A test run (`testSkillVersionId`) offers exactly one version, also when the skill is private or off.

## Workflows (`apps/worker/src/workflow.ts`)

- `packages/shared/src/workflow.ts` describes the graph. The web app edits it, the API checks it and the worker runs it, so all three use the same rules.
- A run copies the definition. Later edits do not change it.
- `WorkflowStep` rows are the only state. `advanceWorkflow` reads them, does what is possible and returns. A restart continues at the same place.
- Steps that do work (agent, model, tool, API, approval) are child runs. Conditions, merges and waiting are decided at once. At most four steps run at the same time.
- Every five seconds the worker starts due schedules and wakes runs whose waiting time is over. `dedupeKey` stops two workers from starting the same schedule twice.

## Chat and notifications

- Each chat message is a `Task` with an agent run and a `conversationId`. So tools, approvals, limits, usage and recovery work as in every other run.
- The worker gives the model the last 20 finished turns, up to 40,000 characters.
- While a model answers, the gateway looks once per second whether the run was stopped, and then ends the call.
- After each job the worker writes notifications. The pair of person and key is unique, so a repeated job does not notify twice.

## Memory and knowledge (`packages/shared/src/knowledge.ts`)

- **Memory** holds short notes. A run gets the active notes of its workspace, project and agent, and those about the person who started it, up to 5,000 characters. Notes that share words with the task come first.
- An agent can only suggest a note with the `remember` tool. It counts after a person accepts it. Expired notes are deleted every minute.
- **Knowledge** holds documents. The API reads the text, splits it at headings and paragraphs into passages of about 1,200 characters, and puts an `index` job in the queue. The worker then asks Cloudflare for one vector per passage (`@cf/baai/bge-m3`).
- A search joins two lists: PostgreSQL full-text search, and similarity of vectors. For speed, the database first compares one bit per dimension and the best 100 are then compared exactly. This needs no database extension. Move to `pgvector` if a workspace needs more than the limit of 500 documents.
- Without a Cloudflare account, or when it does not answer, only words are searched and the result says so.
- **Task memory** is the saved state of a run (`AgentRun.plan`) and the `search_past_results` tool.

## Tools

- `ToolRegistry` holds executable tools; `ToolDefinition` (DB) holds operator overrides.
- `web_search` calls `${TAVILY_API_URL}/search`. Missing `TAVILY_API_KEY` → `ToolError("TOOL_NOT_CONFIGURED")` before any network call. Invalid input → `TOOL_INVALID_INPUT`. An empty result is a normal answer with a note, so the agent can search again. Used-up Tavily limit → `TOOL_QUOTA_EXHAUSTED`. Optional inputs: `maxResults`, `topic` (`general` or `news`) and `timeRange`. News results include a publication date. HTTP/network errors → `TOOL_PROVIDER_ERROR`.
- `read_web_page` fetches a page or PDF and returns text in parts of 8,000 characters. `browser_read` and `browser_submit_form` need `BROWSER_EXECUTABLE_PATH`.
- A tool can have `authorize(input, web)` for rules about the input. The gateway runs it before the approval and again before the call.
- Registry is synced to `ToolDefinition` at API startup (`syncToolDefinitions`), preserving overrides.

## Data model (Prisma)

`Workspace` → `Project` → `Task` → `AgentRun` (1..n). `WorkspaceMember` links users to workspaces with a role. `AgentProfile` belongs to a workspace, or is built-in when `workspaceId` is null. It is referenced by tasks and runs (`onDelete: Restrict`). `AgentRun` has `ToolExecution` (unique `runId, callId`) and `ApprovalRequest` (1:1 with `ToolExecution` when created for approval), and `ExecutionLog`. A team run has one `ExecutionPlan` with `PlanStep` rows. `UsageRecord`, `ModelRoute`, `ModelPrice`, `WorkspaceToolPolicy`, `WorkspaceInvitation` and `AuditEvent` belong to a workspace. `AiProviderConnection` and the GitHub tables belong to a user. `ToolDefinition`, `ProviderSetting`, `WorkerHeartbeat` complete the model. A `Workflow` has `WorkflowVersion` rows, and each run of it a `WorkflowRun` with `WorkflowStep` rows. A `Conversation` and a `Notification` belong to one person in one workspace. JSON columns store `Project.config`, `Task.input`, `AgentRun.input/output/plan`, tool input/output and log data.

## Security

- Passwords: bcrypt (10 rounds). Tokens: HS256 JWT via `jose`, subject = user id, TTL `AUTH_TOKEN_TTL_SECONDS`. Secrets are read from env; API responses never include hashes or keys.
- Accounts carry a `sessionVersion`, which is also in each token. A new password raises it, and that ends all older sessions. The first account becomes the admin. `ALLOW_SIGN_UP=false` closes sign-up to people without an invitation.
- The web app sends a content security policy (`next.config.ts`).
- Rate limiting: `@fastify/rate-limit` (1000/min global, 20/min for signing in, making an account and changing a password).
- Validation: every body, param and query passes a Zod schema; failures return `400 VALIDATION_ERROR` with issue details.
- Authorization: by workspace membership and role. See [SECURITY.md](SECURITY.md).
- Redaction: `redactSecrets` / `redactValue` mask env values, credential URLs, bearer tokens, `tvly-` keys and secret-named fields in logs, stored errors and tool output.
- CORS restricted to `WEB_ORIGIN` origins.

## Frontend

Next.js App Router. The `(app)` route group renders `AppShell` (sidebar navigation, user menu, logout) and redirects to `/login` when no token exists. All data pages use the real API, show loading, empty and error states, validate forms with shared Zod schemas, and use confirm dialogs for destructive or irreversible actions (delete, cancel run, approve/reject tool actions). Run details, runs list, approvals and system status poll while active.

The shell also looks after the keyboard focus for all pages (`useKeepFocus`): when the button in use disappears, the focus moves to the closest part of the page instead of back to the top.

## Testing strategy

- Unit tests without infrastructure: shared package (states, schemas, redaction, providers, tool adapter, topology, registry), API auth helpers, worker topology.
- Integration tests with real PostgreSQL (`TEST_DATABASE_URL`): API endpoints through Fastify `inject` with a fake publisher; engine lifecycle Test A (approve) and Test B (reject).
- Integration tests with real RabbitMQ under isolated test topology names: ack, retry, dead-letter, malformed payloads.
- In a real browser against a running stack: the journey of a new user (`test:e2e`, real models) and the keyboard check (`test:keyboard`, mock model).
- `test:load` measures a running stack.
- CI runs lint, build, typecheck and the first three groups.
