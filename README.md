# OrchestAI

AI agent orchestration platform. Run one agent or a team of agents, and approve plans and sensitive actions before they happen.

**Status:** phases 1 to 11 of the [V2 plan](docs/V2_IMPLEMENTATION_PLAN.md) are built. Cloudflare Workers AI is tested with real models. Web search is tested too. Other AI providers and GitHub are not tested live yet. See [what works and what does not](docs/IMPLEMENTATION_STATUS.md).

You create a project, give it a task, and an agent run starts. The worker picks the job from RabbitMQ, calls the configured LLM provider, and pauses the run whenever the agent wants to use a tool that needs human permission (for example `web_search`). A reviewer approves or rejects the action in the approval inbox. A rejected action never runs.

## Highlights

- **Monorepo (npm workspaces, TypeScript):** Next.js 15 web app, Fastify 5 REST API, RabbitMQ worker, shared package.
- **PostgreSQL + Prisma:** schema, migration, seed data.
- **RabbitMQ job pipeline:** durable queues, persistent messages, manual acks, retry queue with delay, dead-letter queue, reconnect, graceful shutdown, worker heartbeat. No Redis.
- **Shared state model:** `queued`, `running`, `awaiting_approval`, `completed`, `failed`, `rejected`, `cancelled` in the database, API, worker and UI.
- **AI providers:** Cloudflare Workers AI is the default and has a free daily allowance. You can also connect Anthropic, OpenAI, Gemini, OpenRouter and any OpenAI-compatible service, with your own API key from **Settings**. `mock` gives fixed test answers and needs no key.
- **Automatic routing:** pick models per kind of task, with fallbacks. Each run's log explains the choice.
- **Usage and budgets:** tokens, reported cost and estimated cost per model and agent, with monthly limits per workspace, provider and member, and warnings at 80%.
- **Team runs:** a lead agent makes a plan, a person approves it, steps run in parallel, and the lead combines the results.
- **Workflows:** a visual editor for steps such as agents, models, tools, conditions, approvals and waiting. Start them by hand, on a schedule or with a signed webhook. 12 templates are included.
- **Chat:** talk to an agent, with tools and approvals inside the chat. Chats are private.
- **Notifications:** approvals that wait, runs that ended, and schedules or connections that stopped working.
- **Workspaces:** five roles, invitation links, tool rules and an audit trail.
- **Skills:** write instructions once and give them to several agents. They use the open `SKILL.md` format. See [examples/skills](examples/skills/check-sources/SKILL.md).
- **MCP and plugins:** connect MCP servers, Slack, Discord, Notion and Google Workspace. See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) for what was tested with real services.
- **Knowledge and memory:** add PDFs, files and web pages that agents search and cite. Keep short notes about people, projects and agents.
- **Web:** read pages and PDFs, use a separate browser for pages with JavaScript, and send forms after approval.
- **Web search:** `web_search` through Tavily. Requires human approval. If `TAVILY_API_KEY` is missing, the UI shows "not configured" and the tool fails with `TOOL_NOT_CONFIGURED`; it never invents results.
- **Security:** see [docs/SECURITY.md](docs/SECURITY.md).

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

### Connect Cloudflare Workers AI

1. In the Cloudflare dashboard, open **Workers AI** and select **Use REST API**.
2. Create a Workers AI API token and copy the account ID.
3. Put both in `.env`:

   ```
   LLM_PROVIDER=cloudflare
   CLOUDFLARE_ACCOUNT_ID=<your account ID>
   CLOUDFLARE_API_TOKEN=<your token>
   ```

4. Run `npm run db:seed`. It moves the sample agent from the mock provider to Cloudflare. Your own agents do not change.
5. Restart the API and worker. Then open **Settings** and select **Test shared account**.

The free allowance is 10,000 neurons a day for the whole Cloudflare account. The **Usage** page shows how much the workspace used. On the Workers Free plan, calls stop when it is used up. On Workers Paid, Cloudflare charges for more. Everyone who can sign in shares this account, so do not open sign-up to the public with it.

To try the app without any account, set `LLM_PROVIDER=mock` before the first setup, or choose **Mock** on an agent.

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

## Try a team run

1. Go to **New task** and choose **A team of agents**.
2. Write a title and instructions, then start the task. It works with Cloudflare or the mock provider.
3. Open the run. Approve the plan at the bottom of the page or in **Approvals**.
4. The steps run and the lead agent writes the final answer.

## Try the approval flow

1. Create a project (or open **Getting Started**).
2. Go to **New task** and pick the seeded **General Assistant** agent, which can use `web_search`.
3. Write instructions that start with `Search: <your query>`, for example `Search: AI agent orchestration best practices`.
4. The agent requests `web_search`. The run moves to `awaiting_approval` and the request appears in **Approval inbox**.
5. **Approve:** the API publishes a resume job, the worker executes the real Tavily tool and finishes the run. Without `TAVILY_API_KEY` the tool fails with a clear "not configured" error; the run ends `failed`.
6. **Reject:** the run ends `rejected`, the tool is never executed, and no job is published.

To use real services:

- `TAVILY_API_KEY` enables the real `web_search` tool. Create a key at tavily.com, add it to `.env` and restart the API and worker. Each search needs approval unless the platform admin changes that in **Tool registry**.

To use another AI provider, open **Settings**, connect it with your API key, then choose it on an agent. Apart from Cloudflare, keys in `.env` are not used for runs. A Claude or ChatGPT subscription is not an API key.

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
- [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) — MCP servers and plugins
- [docs/SECURITY.md](docs/SECURITY.md) — access rules, secrets, known gaps
- [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) — what is done, tested and missing
- [docs/V2_IMPLEMENTATION_PLAN.md](docs/V2_IMPLEMENTATION_PLAN.md) — roadmap
- [CHANGELOG.md](CHANGELOG.md)
