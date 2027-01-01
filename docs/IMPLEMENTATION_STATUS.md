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
| 7 | Tool gateway | Done | One checkpoint for every tool call. The rules for changes were used live with an MCP tool |
| 8 | Skills | Done | Live. Agents do not load a fitting skill every time. See the comparison below |
| 9 | MCP | Done | Live with official reference servers on the same machine, also with OAuth. No public server tested |
| 10 | Plugins | Needs live check | Slack, Discord, Notion and Google Workspace are built. No accounts were available. See [INTEGRATIONS.md](INTEGRATIONS.md) |
| 11 | Browser and search | Done | Live: page reader, browser and screenshot on developers.cloudflare.com. Forms are tested on a local site only |
| 12 | Memory and knowledge | Done | Live: four real documents, search by words and meaning with Cloudflare, and an agent run that cited them |
| 13 | Visual workflow engine | Done | Live: four templates, a schedule and a signed webhook. See below |
| 14 | Product screens | Done | Chat, tasks, logs, notifications and the overview were added. Every built feature has a screen |
| 15 | Usage, limits and governance | Done | Limits and warnings were checked with the real model. No traces for outside tools such as OpenTelemetry |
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
| Usage, prices, budgets, limits for providers and members, warnings | `/usage`, `/models` | Usage, Models | `routes/models.ts`, `shared/src/budgets.ts`, `worker/src/gateway.ts` |
| Data retention, permission history | `/workspaces/:id/retention`, `/workspaces/:id/audit?kind=` | Workspace | `shared/src/retention.ts` |
| Team runs with an approved plan | `/tasks` with `mode: "team"` | New task, Run details | `shared/src/plan.ts`, `worker/src/team.ts` |
| Skills: versions, import and export as `SKILL.md`, test runs | `/skills` | Skills, Agents | `worker/src/skills.ts`, `routes/skills.ts`, `shared/src/skill-file.ts` |
| MCP servers | `/mcp/servers` | MCP servers | `shared/src/mcp.ts`, `shared/src/integrations.ts` |
| Plugins | `/plugins` | Integrations | `shared/src/plugins/` |
| Trying a tool by hand | `/tools/:name/try` | MCP servers, Integrations | `api/src/routes/integrations.ts` |
| Page reader and browser | `/runs/:id/files/:fileId` | Tools, run details | `shared/src/tools/web-page.ts`, `shared/src/tools/browser.ts` |
| Website rules | `/workspaces/:id/web-access` | Tools | `shared/src/tools/web-access.ts` |
| Memory | `/memories` | Memory, Agents | `shared/src/knowledge.ts`, `api/src/routes/knowledge.ts` |
| Knowledge: documents, search, citations | `/knowledge/documents`, `/knowledge/search` | Knowledge | `shared/src/knowledge.ts`, `shared/src/tools/workspace-data.ts` |
| Workflows: editor, versions, schedules, webhooks, retry | `/workflows`, `/hooks/workflows/:id`, `/api-keys` | Workflows, Integrations | `shared/src/workflow.ts`, `worker/src/workflow.ts`, `routes/workflows.ts` |
| Chat | `/conversations` | Chat | `routes/chat.ts`, `components/Chat.tsx` |
| Notifications | `/notifications` | Notifications | `shared/src/notifications.ts`, `routes/activity.ts` |
| Task list, run again, workspace log | `/tasks`, `/tasks/:id/runs`, `/logs` | Tasks, Logs | `services/tasks.ts`, `routes/activity.ts` |
| GitHub connection screens | `/github/*` | Settings, `/github/setup` | `components/GitHubConnection.tsx` |

## Database migrations

- `20270101090000_workspaces_rbac`: moves each user's V1 projects into a personal workspace. V1 agents become built-in agents. Tested on a database with V1 rows.
- `20270102090000_model_gateway_and_team_runs`: only adds tables and columns.
- `20270103090000_usage_neurons`: adds one column for Cloudflare's usage unit.
- `20270104090000_tool_gateway`: adds columns for limits, tool version and error code, and replaces one index.
- `20270105090000_skills`: only adds tables and one column.
- `20270106090000_mcp_and_plugins`: only adds tables.
- `20270107090000_web_access_and_run_files`: adds one table and two columns.
- `20270108090000_memory_and_knowledge`: adds three tables, one column and a full-text index. Three columns of `UsageRecord` may now be empty.
- `20270109090000_workflows`: adds tables for workflows and API keys.
- `20270110090000_chat_and_notifications`: adds two tables and one column.
- `20270111090000_limits_and_retention`: adds one table and two columns. Nothing is deleted until an owner sets a time.

## Test evidence

| Suite | Tests | Uses |
| --- | --- | --- |
| Shared | 106 | No infrastructure |
| API | 86 | Real PostgreSQL, fake job queue |
| Worker | 66 | Real PostgreSQL and RabbitMQ, fake network replies |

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

**Skills: verified on 2027-01-01** with the example skill `check-sources` and one question about a current interest rate, asked four times with and four times without the skill. The search results contained different values.

| | Loaded the skill | Named the sources that disagree | Tokens per run |
| --- | --- | --- | --- |
| Without the skill | - | 1 of 4 | 3,045 to 3,439 |
| With the skill | 3 of 4 | 3 of 4 | 3,057 to 7,182 |

The three runs that loaded the skill are the three that named them. An unrelated task (a haiku) did not load it. This is a small sample with one model.

**Knowledge: verified on 2027-01-01** with two Cloudflare documentation pages and two files of this project. Three questions found the right passage first, also when they used other words than the document. A question with no answer in the documents returned nothing. Searches took 140 to 220 ms. An agent answered two price and limit questions from the stored pages, named the documents, and suggested one note.

**Workflows: verified on 2027-01-01** with Cloudflare and Tavily:

| Template | Time | Result |
| --- | --- | --- |
| Invoice check | 6 s and one approval | Read the fields and followed the right branch |
| Research brief | 49 s and two approved searches | One source was a preview copy of the original site, one was a third-party blog |
| Support reply | 21 s | Had no stored facts, said so, and asked a person |
| Meeting notes | 14 s | Two steps ran next to each other. It suggested one note |

A schedule started by itself. A signed webhook got 202, the same one again 200 with the same run, and a wrong signature 401. The other eight templates are only checked for completeness, not run with a real model.

**Chat: verified on 2027-01-01** in the browser with Cloudflare and Tavily. Three answers took 2 to 17 seconds. The agent remembered a name from the first message, and it asked for approval before it searched. Stopping ended a long answer.

Not verified, because each needs a credential that is not available:

| Integration | Needs |
| --- | --- |
| Anthropic, OpenAI, Gemini, OpenRouter | An API key for each, added in Settings |
| GitHub | A registered GitHub App and the `GITHUB_*` variables |
| Slack, Discord, Notion, Google Workspace | An account for each. See [INTEGRATIONS.md](INTEGRATIONS.md) |

## Known limits

- Search by words uses English word forms. Other languages are found by meaning, or by the exact word.
- Passages that are less than 45% similar to a question are left out. This limit was chosen by trying a few questions, not measured on a large set.
- Scanned PDFs have no text, so they cannot be added.
- A web page in Knowledge is a copy. It is not updated.
- The model decides whether to load a skill. In a live test it skipped a fitting skill once in four runs.
- The input and output description of a skill is text for the agent. OrchestAI does not check the answer against it.
- Skill import reads one `SKILL.md` file. It does not read folders, scripts or links.
- Agents are told to report when sources disagree, but the default model does not do it reliably. In a live test, two of five sources gave another repo rate and the answer did not mention it. Check important facts against the search results on the run page.
- Nothing checks the quality of a source. One live answer cited LinkedIn and Medium posts.
- The kind of task is decided by counting words, mostly English ones. Other languages use the "general" route.
- Budgets are checked before each call. Parallel calls can go slightly over.
- A cost limit ignores calls with no reported cost and no entered price. Use a token limit as well.
- If one step of a team run fails, the run fails. Finished step results stay readable, but there is no "retry this step" button.
- The sign-in token is kept in browser storage. A script injection bug would expose it. Move it to an HttpOnly cookie before public use.
- There is no password reset and no email verification. An invitation checks the account's email address, but nobody has proved that they own that address.
