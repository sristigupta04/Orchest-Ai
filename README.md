# OrchestAI

AI agent orchestration platform with a human approval gate for sensitive tool actions.

You create a project, give it a task, and an agent run starts. The worker picks the job from RabbitMQ, calls the configured LLM provider, and pauses the run whenever the agent wants to use a tool that needs human permission (for example `web_search`). A reviewer approves or rejects the action in the approval inbox. A rejected action never runs.

## Highlights

- **Monorepo (npm workspaces, TypeScript):** Next.js 15 web app, Fastify 5 REST API, RabbitMQ worker, shared package.
- **PostgreSQL + Prisma:** schema, migration, seed data.
- **RabbitMQ job pipeline:** durable queues, persistent messages, manual acks, retry queue with delay, dead-letter queue, reconnect, graceful shutdown, worker heartbeat. No Redis.
- **Shared state model:** `queued`, `running`, `awaiting_approval`, `completed`, `failed`, `rejected`, `cancelled` in the database, API, worker and UI.
- **LLM providers:** `mock` (default, local, no credentials) and an optional Anthropic-compatible Messages API provider (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, model per agent).
- **Tool registry:** `web_search` through Tavily. Requires human approval. If `TAVILY_API_KEY` is missing, the UI shows "not configured" and the tool fails with `TOOL_NOT_CONFIGURED`; it never invents results.
- **12 screens:** Login, Dashboard, Projects, Project details, Agents, Task creation, Runs, Run details, Approval inbox, Tool registry, Settings, System status.
- **Security:** bcrypt password hashing, HS256 JWT (`jose`), Zod validation, rate limiting, per-user data scoping, secret redaction in logs.

## Repository layout

```
apps/
  web/        Next.js App Router UI (Tailwind, Ocean Blue theme)
  api/        Fastify REST API, Prisma schema/migrations/seed
  worker/     RabbitMQ consumer + orchestration engine + heartbeat
packages/
  shared/     Types, states, schemas, queue contract, providers, tools, redaction
  config/     Shared configuration helpers
infra/docker/ Docker Compose for PostgreSQL and RabbitMQ
scripts/      setup, verify, health-check, clean, prisma wrapper
docs/         Architecture, local development, API reference
```

## Quick start

Requirements: Node.js 20+ (tested on v26), npm, Docker Desktop (or Docker Engine with Compose).

```bash
npm install
npm run setup        # creates .env if needed, starts Postgres + RabbitMQ, migrates and seeds
```

Then start the three processes in separate terminals:

```bash
npm run dev:api      # http://127.0.0.1:4000
npm run dev:worker   # consumes jobs from RabbitMQ
npm run dev:web      # http://127.0.0.1:3000
```

Sign in with the seeded local demo account:

- Email: `demo@orchestai.local`
- Password: `orchestai-demo`

These credentials are for local development only. The password is stored as a bcrypt hash in the database.

## Ports

| Service | Address |
| --- | --- |
| Web app | http://127.0.0.1:3000 |
| API | http://127.0.0.1:4000 |
| PostgreSQL | `127.0.0.1:55432` (host port 5432 is often taken; see `docs/LOCAL_DEVELOPMENT.md`) |
| RabbitMQ AMQP | `127.0.0.1:5672` |
| RabbitMQ management UI | http://127.0.0.1:15672 |

## Try the approval flow

1. Create a project (or open **Getting Started**).
2. Go to **New task**, pick the seeded **General Assistant** agent (mock provider, tool `web_search`).
3. Write instructions that start with `Search: <your query>`, for example `Search: AI agent orchestration best practices`.
4. The mock provider requests `web_search`. The run moves to `awaiting_approval` and the request appears in **Approval inbox**.
5. **Approve:** the API publishes a resume job, the worker executes the real Tavily tool and finishes the run. Without `TAVILY_API_KEY` the tool fails with a clear "not configured" error; the run ends `failed`.
6. **Reject:** the run ends `rejected`, the tool is never executed, and no job is published.

Add real keys to `.env` to use real services:

- `TAVILY_API_KEY` enables the real `web_search` tool.
- `ANTHROPIC_API_KEY` (and optionally `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`) enables the Anthropic-compatible provider. Select provider `anthropic` and a model on the agent profile.

## Scripts (root)

| Script | Purpose |
| --- | --- |
| `npm run setup` | Create `.env`, start Docker infra, generate client, migrate, seed |
| `npm run dev:api` / `dev:worker` / `dev:web` | Start services in watch mode |
| `npm run build` | Build shared, API, worker and web |
| `npm run start:api` / `start:worker` / `start:web` | Run built services |
| `npm run typecheck` | Typecheck every workspace |
| `npm run lint` | ESLint over the repo |
| `npm test` | Build shared, then run shared, API and worker tests |
| `npm run test:unit` / `test:integration` | Subsets of the test suite |
| `npm run verify` | typecheck, lint, build, test (`-- --fast` skips tests) |
| `npm run health` | Check API liveness/readiness, web, RabbitMQ management |
| `npm run infra:up` / `infra:down` / `infra:ps` / `infra:logs` | Docker Compose helpers |
| `npm run db:generate` / `db:migrate` / `db:migrate:dev` / `db:seed` / `db:studio` | Prisma helpers |
| `npm run clean` | Remove build output |

## Tests

- `packages/shared`: states, schemas, redaction, mock and Anthropic providers (fake fetch), `web_search` tool (fake fetch), queue topology, tool registry.
- `apps/api`: token service and password hashing (unit); API integration tests against PostgreSQL using Fastify `inject` with a fake publisher (auth, scoping, projects, agents, tasks, tools, approvals approve/reject, cancel, dashboard, providers, system).
- `apps/worker`: topology (unit); engine lifecycle against PostgreSQL with mocked fetch (Test A approve → tool runs once → completed; Test B reject → tool never runs → rejected; missing Tavily key; provider errors and retries; cancellation); RabbitMQ consumer integration (ack, retry queue with increased attempt, dead-letter, malformed messages).

Integration tests use `TEST_DATABASE_URL` (database `orchestai_test`) and apply migrations automatically. RabbitMQ tests use the local broker.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — components, run lifecycle, queue design, safety invariants
- [docs/LOCAL_DEVELOPMENT.md](docs/LOCAL_DEVELOPMENT.md) — environment, commands, troubleshooting
- [docs/API.md](docs/API.md) — REST API reference

## Security notes

- `.env` is git-ignored; `.env.example` contains placeholders only.
- API keys are read from environment variables and are never stored in the database or returned by the API.
- Logs and stored error text pass through secret redaction (`packages/shared/src/redact.ts`).
- Every project, task, run and approval query is scoped to the signed-in user.
