# OrchestAI

Run one AI agent or a team of them, and approve plans and sensitive actions before they happen.

**Status:** all 16 phases of the [V2 plan](docs/V2_IMPLEMENTATION_PLAN.md) are built. Cloudflare Workers AI and web search are tested with real services. Other AI providers, GitHub, Slack, Discord, Notion and Google Workspace need accounts and are not tested live yet. See [what works and what does not](docs/IMPLEMENTATION_STATUS.md) and [what is next](docs/ROADMAP.md).

You create a project and give it a task. An agent starts to work, and waits whenever it wants to use a tool that needs permission, for example a web search. A person approves or rejects that on the Approvals page. A rejected action never runs.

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
infra/docker/ Docker Compose for development and for a whole server, image build
scripts/      setup, verify, health check, browser journey, load check
docs/         See the list at the end
```

## Quick start

Requirements: Node.js 22.12+ (tested on v22 and v26), npm, Docker Desktop (or Docker Engine with Compose).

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

This account is for local development only. The seed refuses to create it when `NODE_ENV=production`.

To run it on a server, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Ports

| Service | Address |
| --- | --- |
| Web app | http://127.0.0.1:3000 |
| API | http://127.0.0.1:4000 |
| PostgreSQL | `127.0.0.1:55432` (host port 5432 is often taken; see `docs/DEVELOPMENT_GUIDE.md`) |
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
4. The agent requests `web_search`. The run moves to `awaiting_approval` and the request appears in **Approvals**.
5. **Approve:** the API publishes a resume job, the worker executes the real Tavily tool and finishes the run. Without `TAVILY_API_KEY` the tool fails with a clear "not configured" error; the run ends `failed`.
6. **Reject:** the run ends `rejected`, the tool is never executed, and no job is published.

To use real services:

- `TAVILY_API_KEY` enables the real `web_search` tool. Create a key at tavily.com, add it to `.env` and restart the API and worker. Each search needs approval unless the platform admin changes that in **Tools**.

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
| `npm run test:e2e` | Play the journey of a new user in a real browser against the running stack |
| `npm run test:keyboard` | Check keyboard use and narrow screens in a real browser. Costs nothing |
| `npm run test:load` | Measure the running stack with 20 people and 60 runs |
| `npm run admin -- reset-password <email>` | Set a new password for an account. `make-admin <email>` makes it a platform admin |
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

| File | Content |
| --- | --- |
| [DEVELOPMENT_GUIDE](docs/DEVELOPMENT_GUIDE.md) | Setup, variables, commands, tests, common problems |
| [DEPLOYMENT](docs/DEPLOYMENT.md) | Running it on a server: TLS, backups, updates, accounts |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | The parts and how they work |
| [SYSTEM_DESIGN](docs/SYSTEM_DESIGN.md) | Why it is built this way, what happens when something breaks, measured load |
| [DATABASE_SCHEMA](docs/DATABASE_SCHEMA.md) | What each table is for |
| [API_REFERENCE](docs/API_REFERENCE.md) | REST API |
| [INTEGRATIONS](docs/INTEGRATIONS.md) | MCP servers and plugins |
| [SECURITY](docs/SECURITY.md) | Access rules, secrets, known gaps |
| [ACCESSIBILITY](docs/ACCESSIBILITY.md) | Audit, fixes, what is not tested |
| [IMPLEMENTATION_STATUS](docs/IMPLEMENTATION_STATUS.md) | What is done, tested and missing |
| [ROADMAP](docs/ROADMAP.md) | What is open |
| [CHANGELOG](CHANGELOG.md) | Changes |
