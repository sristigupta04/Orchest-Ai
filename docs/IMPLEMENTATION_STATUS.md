# Implementation status

Last checked: 2027-01-01. States: **Done** (built and tested), **Partial**, **Missing**, **Needs live check** (built, tested only against fake responses).

## Phases

| # | Phase | State | Notes |
| --- | --- | --- | --- |
| 1 | Audit and baseline repair | Done | V1 did not build or start as committed. See [audit](CURRENT_STATE_AUDIT.md) |
| 2 | Security hardening | Done | Details in [SECURITY.md](SECURITY.md) |
| 3 | Workspaces, roles, invitations, audit trail | Done | Invitations are links. No email is sent |
| 4 | Model gateway, routing, usage, budgets | Done | Live with Cloudflare Workers AI. Other providers need a live check |
| 5 | Planner | Done | Live: three real plans, all valid |
| 6 | Multi-agent runs | Done | Live. See the comparison below |
| 7 | Tool gateway | Done | One checkpoint for every tool call. All current tools only read, so the rules for changes are tested with a test tool only |
| 8 | Skills | Missing | |
| 9 | MCP | Missing | |
| 10 | Plugins | Missing | |
| 11 | Browser and search | Partial | Search through Tavily works live. Agents see short extracts, not whole pages. No browser tool |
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
| Tool gateway: checks, limits per hour, timeouts, audit | `/tools`, `/workspaces/:id/audit?kind=tool_calls` | Tool registry | `worker/src/tool-gateway.ts`, `shared/src/tools/rules.ts` |
| Run leases | - | - | `worker/src/engine.ts` |
| Cloudflare Workers AI, the default provider | `/ai-connections`, `/ai-connections/shared/test` | Settings, Usage | `shared/src/providers/index.ts` |
| Providers: Anthropic, OpenAI, Gemini, OpenRouter, custom | `/ai-connections` | Settings | `shared/src/catalog.ts` |
| Automatic routing, fallbacks, health ordering | `/models/routes` | Models, Agents | `shared/src/routing.ts`, `worker/src/gateway.ts` |
| Usage, prices, monthly budgets | `/usage`, `/models` | Usage, Models | `routes/models.ts` |
| Team runs with an approved plan | `/tasks` with `mode: "team"` | New task, Run details | `shared/src/plan.ts`, `worker/src/team.ts` |
| GitHub connection screens | `/github/*` | Settings, `/github/setup` | `components/GitHubConnection.tsx` |

## Database migrations

- `20270101090000_workspaces_rbac`: moves each user's V1 projects into a personal workspace. V1 agents become built-in agents. Tested on a database with V1 rows.
- `20270102090000_model_gateway_and_team_runs`: only adds tables and columns.
- `20270103090000_usage_neurons`: adds one column for Cloudflare's usage unit.
- `20270104090000_tool_gateway`: adds columns for limits, tool version and error code, and replaces one index.

## Test evidence

| Suite | Tests | Uses |
| --- | --- | --- |
| Shared | 77 | No infrastructure |
| API | 49 | Real PostgreSQL, fake job queue |
| Worker | 40 | Real PostgreSQL and RabbitMQ, fake network replies |

A browser run on the real local stack (web, API, worker, PostgreSQL, RabbitMQ) covered: sign in, team creation, AI connection, routing with a failing first model, team plan, invitation of a second person, approval by that person, completion, usage and audit trail. The AI in that run was the mock provider and a local stand-in server. The script is not part of the repository.

## Live integrations

**Cloudflare Workers AI: verified on 2027-01-01** on the Workers Free plan. Checked with real calls: key test and model list, single runs, team runs, tool requests with approval and rejection, automatic routing, and fallback from a paid-only model. Not seen live: the error for a used-up allowance. It is tested with the error code from Cloudflare's documentation.

One agent compared with a team, on three tasks with Gemma 4 26B:

| Task | One agent | Team | Difference in the answer |
| --- | --- | --- | --- |
| Launch plan with a budget | 18 s, 1 call | 104 s, 4 calls | The team added food registration and noticed a missing delivery cost |
| Price rise email | 6 s, 1 call | 51 s, 3 calls | No real difference |
| Shift schedule puzzle | 31 s, 1 call | 107 s, 4 calls | Both correct |

This is one try per task, with several running at the same time, so the times are rough. Both email answers also invented a promise: that customers can still order at the old price this month.

**Tavily web search: verified on 2027-01-01** with real searches by one agent and by a team. The first runs gave outdated answers, because the model assumed it was 2024 and did not believe the search results. Agents now get today's date and rules for using results. The repo rate and news answers after the change were compared with the search results and matched. With the hourly limit reached, three real runs finished and said what they could not check. Not seen live: the error for a used-up Tavily account.

Not verified, because each needs a credential that is not available:

| Integration | Needs |
| --- | --- |
| Anthropic, OpenAI, Gemini, OpenRouter | An API key for each, added in Settings |
| GitHub | A registered GitHub App and the `GITHUB_*` variables |

## Known limits

- Agents are told to report when sources disagree, but the default model does not do it reliably. In a live test, two of five sources gave another repo rate and the answer did not mention it. Check important facts against the search results on the run page.
- Agents read short extracts of pages, and nothing checks the quality of a source. One live answer cited LinkedIn and Medium posts.
- The kind of task is decided by counting words, mostly English ones. Other languages use the "general" route.
- Budgets are checked before each call. Parallel calls can go slightly over.
- A cost limit ignores calls with no reported cost and no entered price. Use a token limit as well.
- If one step of a team run fails, the run fails. Finished step results stay readable, but there is no "retry this step" button.
- The sign-in token is kept in browser storage. A script injection bug would expose it. Move it to an HttpOnly cookie before public use.
- There is no password reset and no email verification. An invitation checks the account's email address, but nobody has proved that they own that address.
