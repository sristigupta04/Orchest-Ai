# Development guide

## Prerequisites

- Node.js 22.12 or newer and npm 10+ (tested with Node v22 and v26).
- Docker Desktop (Windows/macOS) or Docker Engine with Compose v2/v5.
- Free host ports: 3000, 4000, 5672, 15672, 55432.

## First-time setup

```bash
npm install
npm run setup
```

`npm run setup` does the following:

1. Copies `.env.example` to `.env` when `.env` is missing and generates a random local `AUTH_SECRET`. An existing `.env` is kept.
2. Starts `orchestai-postgres` and `orchestai-rabbitmq` with Docker Compose and waits for PostgreSQL.
3. Runs `prisma generate`, `prisma migrate deploy` and the seed.

Use `npm run setup -- --skip-infra` when PostgreSQL and RabbitMQ are already running.

## Environment variables (`.env`)

| Variable | Default (local) | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | |
| `API_HOST` / `API_PORT` | `127.0.0.1` / `4000` | API binds to localhost only |
| `WEB_ORIGIN` | `http://localhost:3000,http://127.0.0.1:3000` | CORS allow-list (comma separated). Add both spellings so the web app works from either URL. |
| `NEXT_PUBLIC_API_URL` | `http://127.0.0.1:4000` | API base for the web app; the web app also falls back to this default |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `orchestai` / `orchestai_dev_password` / `orchestai` | Local Docker credentials |
| `POSTGRES_TEST_DB` | `orchestai_test` | Created by `infra/docker/postgres-init` on first start |
| `POSTGRES_PORT` | `55432` | Host port mapped to container 5432 |
| `DATABASE_URL` | `postgresql://orchestai:...@127.0.0.1:55432/orchestai?schema=public` | Prisma connection |
| `TEST_DATABASE_URL` | `...@127.0.0.1:55432/orchestai_test?schema=public` | Used only by tests |
| `RABBITMQ_URL` | `amqp://orchestai:...@127.0.0.1:5672` | Producer and consumer |
| `RABBITMQ_MANAGEMENT_URL` | `http://127.0.0.1:15672` | Used by `npm run health` |
| `AUTH_SECRET` | random local value | Must be 32+ random characters in any shared environment |
| `AUTH_TOKEN_TTL_SECONDS` | `86400` | JWT lifetime |
| `ALLOW_SIGN_UP` | `true` | `false`: only people with an invitation can make an account |
| `TRUST_PROXY` | empty | Address or network of your reverse proxy |
| `LLM_PROVIDER` | `cloudflare` | Default provider for the sample agent and for automatic agents without routes. Use `mock` to work offline |
| `CLOUDFLARE_ACCOUNT_ID` | empty | Cloudflare account shared by everyone on this installation |
| `CLOUDFLARE_API_TOKEN` | empty | Workers AI API token. Never returned by the API |
| `CLOUDFLARE_MODEL` | `@cf/google/gemma-4-26b-a4b-it` | Default Cloudflare model |
| `ANTHROPIC_API_KEY` | empty | Status hint only. Runs use the key saved in **Settings** |
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com` | Gateway or compatible endpoint |
| `ANTHROPIC_MODEL` | empty | Optional fallback model; normally set per agent profile |
| `TAVILY_API_KEY` | empty | Enables real `web_search`; without it the tool reports "not configured" |
| `TAVILY_API_URL` / `TAVILY_TIMEOUT_MS` | `https://api.tavily.com` / `15000` | |
| `WORKER_ID` / `WORKER_CONCURRENCY` / `WORKER_HEARTBEAT_MS` | `worker-1` / `3` / `5000` | |
| `RETRY_DELAY_MS` / `MAX_JOB_ATTEMPTS` | `5000` / `3` | Retry queue TTL and maximum attempts |
| `LLM_TIMEOUT_MS` | `120000` | Optional; provider request timeout (shared default) |

Never commit `.env`. `.env.example` contains placeholders only.

### Why PostgreSQL is on port 55432

Host port 5432 is often already used by another PostgreSQL or container. The Compose service publishes `55432:5432` so OrchestAI does not conflict with existing databases. Change `POSTGRES_PORT` and `DATABASE_URL` / `TEST_DATABASE_URL` together if needed.

## Running the stack

Three processes:

```bash
npm run dev:api      # tsx watch, http://127.0.0.1:4000
npm run dev:worker   # tsx watch, consumes orchestai.runs
npm run dev:web      # next dev, http://127.0.0.1:3000
```

Built mode (after `npm run build`): `npm run start:api`, `npm run start:worker`, `npm run start:web`.

Check the stack from another terminal:

```bash
npm run health
```

Demo login (local only): `demo@orchestai.local` / `orchestai-demo`. New registrations can be created on `/login` (first user becomes admin; the seed already creates the demo admin).

## Database commands

```bash
npm run db:generate      # prisma generate
npm run db:migrate       # prisma migrate deploy (apply committed migrations)
npm run db:migrate:dev -- --name <change>   # create a new migration in development
npm run db:seed          # seed demo data (idempotent)
npm run db:studio        # Prisma Studio
```

Direct SQL:

```bash
docker exec -it orchestai-postgres psql -U orchestai -d orchestai
docker exec orchestai-postgres psql -U orchestai -d postgres -c 'CREATE DATABASE orchestai_test'  # only if missing
```

## Manual approval flow walkthrough

1. Sign in at http://127.0.0.1:3000.
2. Open **Getting Started** (or create a project) and choose **New task** from the project or sidebar.
3. Select **General Assistant** (tools: `web_search`).
4. Instructions: `Search: latest AI orchestration trends`.
5. Submit. The run appears in **Runs**; within a second or two it is `awaiting_approval`.
6. Open **Approvals** or the run details.
   - **Approve** with `TAVILY_API_KEY` unset: the worker resumes, the real tool step runs once and fails with `TOOL_NOT_CONFIGURED`; the run is `failed` with a clear error. With a valid key the tool returns results and the run completes.
   - **Reject**: the run becomes `rejected`; the tool is never executed; the tool execution record stays without `startedAt` and without output.
7. **System status** shows PostgreSQL, RabbitMQ (message/consumer counts), worker heartbeat and LLM provider state; it refreshes every 5 seconds.

## Running tests and verification

```bash
npm test                 # shared + API + worker (needs infra and orchestai_test)
npm run test:unit        # no infrastructure needed
npm run test:integration # API and worker integration tests
npm run verify           # typecheck, lint, build, test
npm run verify -- --fast # typecheck, lint, build only
```

### Browser journey

`npm run test:e2e` plays a new user in a real browser against the stack that is running: account, team, skill, two agents, tool rules, a published workflow, a team task with approvals, result, logs, usage, signing out and in again. It calls real models and searches, takes about two minutes, and leaves its data behind. Set `BROWSER_EXECUTABLE_PATH`, or install Google Chrome.

`E2E_SCREENSHOTS=<folder>` saves a picture of each step. `E2E_RESTART_WORKER="<command>"` runs your command, for example one that kills and restarts the worker, while a step is running. The journey then also proves that the run continues.

### Keyboard and narrow screens

`npm run test:keyboard` checks that the focus is never lost, that one key does not do too much, and that every page fits 320 pixels. It uses the mock model and takes about 15 seconds.

### Load

`npm run test:load` measures a running stack with the mock model. Start the API with `TRUST_PROXY=127.0.0.1`. See [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md#measured-load) for results.

### CI

`.github/workflows/ci.yml` runs lint, build, typecheck and all tests on GitHub for each push.

### Good to know

Integration tests truncate tables in `orchestai_test` and run RabbitMQ tests on temporary queues/exchanges named `orchestai.test.<pid>.<time>.*`, which they delete afterwards. The tests refuse to run if `TEST_DATABASE_URL` does not point to a database whose name contains `test`.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `docker compose` fails to connect | Start Docker Desktop and wait until it is ready |
| `Error: P1001: Can't reach database server` | Run `npm run infra:ps`; start infra with `npm run infra:up`; check the port in `DATABASE_URL` |
| API starts but `/health/ready` returns 503 | Check `infra:logs`; PostgreSQL and RabbitMQ must both be reachable |
| Worker shows `degraded` in System status | Start `npm run dev:worker`; heartbeats are written every `WORKER_HEARTBEAT_MS` |
| Run stays `queued` | No worker is consuming; check worker logs and RabbitMQ management UI |
| Approval returns `503 QUEUE_UNAVAILABLE` | RabbitMQ is down; the approval was rolled back, retry after RabbitMQ is back |
| `web_search` fails with `TOOL_NOT_CONFIGURED` | Set `TAVILY_API_KEY` in `.env` and restart the worker |
| `anthropic` provider fails with "not configured" | Connect the provider in **Settings** as the person who starts the task, then choose a model on the agent |
| Web app cannot reach the API | Ensure the API runs on `127.0.0.1:4000`; the web app uses `NEXT_PUBLIC_API_URL` or the same default |
| Prototype/package compile errors after pulling | `npm run db:generate && npm run build -w @orchestai/shared` |
| Tests fail with "prisma migrate deploy failed" | Test database missing: create `orchestai_test` (see above) or restart infra to run the init script |
| Port already in use (3000/4000) | Stop the other process or change `API_PORT` / run web on another port with `next dev -p` |
| `docker compose down` keeps volumes | `docker compose -f infra/docker/docker-compose.yml --env-file .env down -v` removes data (destructive) |
