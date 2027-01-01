# Implementation status

Last checked: 2027-01-01. States: **Done** (built and tested), **Partial**, **Missing**, **Needs live check** (built, tested only against fake responses).

## Phases

| # | Phase | State | Notes |
| --- | --- | --- | --- |
| 1 | Audit and baseline repair | Done | V1 did not build or start as committed. See [audit](CURRENT_STATE_AUDIT.md) |
| 2 | Security hardening | Done | Details in [SECURITY.md](SECURITY.md) |
| 3 | Workspaces, roles, invitations, audit trail | Done | Invitations are links. No email is sent |
| 4 | Model gateway, routing, usage, budgets | Needs live check | No real AI provider has been called |
| 5 | Planner | Needs live check | Plan quality with a real model is unknown |
| 6 | Multi-agent runs | Needs live check | The flow is tested. Answer quality is unknown |
| 7 | Tool gateway | Partial | Workspace tool rules exist. Rate limits per tool and argument checks at one central point do not |
| 8 | Skills | Missing | |
| 9 | MCP | Missing | |
| 10 | Plugins | Missing | |
| 11 | Browser and search | Partial | Search through Tavily from V1, needs live check. No browser tool |
| 12 | Memory and knowledge | Missing | |
| 13 | Visual workflow engine | Missing | The team plan view is read-only. It is not a workflow editor |
| 14 | Product screens | Partial | Every built feature has a screen. Templates, notifications and reports do not exist |
| 15 | Observability | Partial | Usage page, audit trail and run logs. No traces or alerts |
| 16 | Production readiness | Partial | No load test, deployment guide, backups or CI |

## What was added in V2

| Feature | API | Screen | Main code |
| --- | --- | --- | --- |
| Workspaces and five roles | `/workspaces` | Workspace, sidebar switcher | `services/access.ts`, `shared/src/rbac.ts` |
| Invitations | `/invitations/accept` | Workspace, `/invite` | `routes/workspaces.ts` |
| Audit trail | `/workspaces/:id/audit` | Workspace | `services/access.ts` |
| Tool rules per workspace | `/tools/:name/policy` | Tool registry | `routes/tools.ts` |
| Run leases | - | - | `worker/src/engine.ts` |
| Providers: Anthropic, OpenAI, Gemini, OpenRouter, custom | `/ai-connections` | Settings | `shared/src/catalog.ts` |
| Automatic routing, fallbacks, health ordering | `/models/routes` | Models, Agents | `shared/src/routing.ts`, `worker/src/gateway.ts` |
| Usage, prices, monthly budgets | `/usage`, `/models` | Usage, Models | `routes/models.ts` |
| Team runs with an approved plan | `/tasks` with `mode: "team"` | New task, Run details | `shared/src/plan.ts`, `worker/src/team.ts` |
| GitHub connection screens | `/github/*` | Settings, `/github/setup` | `components/GitHubConnection.tsx` |

## Database migrations

- `20270101090000_workspaces_rbac`: moves each user's V1 projects into a personal workspace. V1 agents become built-in agents. Tested on a database with V1 rows.
- `20270102090000_model_gateway_and_team_runs`: only adds tables and columns.

## Test evidence

| Suite | Tests | Uses |
| --- | --- | --- |
| Shared | 72 | No infrastructure |
| API | 46 | Real PostgreSQL, fake job queue |
| Worker | 30 | Real PostgreSQL and RabbitMQ, fake network replies |

A browser run on the real local stack (web, API, worker, PostgreSQL, RabbitMQ) covered: sign in, team creation, AI connection, routing with a failing first model, team plan, invitation of a second person, approval by that person, completion, usage and audit trail. The AI in that run was the mock provider and a local stand-in server. The script is not part of the repository.

## Live integrations

None verified. Each needs a credential that this environment does not have.

| Integration | Needs |
| --- | --- |
| Anthropic, OpenAI, Gemini, OpenRouter | An API key for each, added in Settings |
| Tavily search | `TAVILY_API_KEY` |
| GitHub | A registered GitHub App and the `GITHUB_*` variables |

## Known limits

- The kind of task is decided by counting words, mostly English ones. Other languages use the "general" route.
- Budgets are checked before each call. Parallel calls can go slightly over.
- A cost limit ignores calls with no reported cost and no entered price. Use a token limit as well.
- If one step of a team run fails, the run fails. Finished step results stay readable, but there is no "retry this step" button.
- The sign-in token is kept in browser storage. A script injection bug would expose it. Move it to an HttpOnly cookie before public use.
- There is no password reset and no email verification. An invitation checks the account's email address, but nobody has proved that they own that address.
