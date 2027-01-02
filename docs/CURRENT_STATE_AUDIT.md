# Current state audit (V1 baseline)

Audited from source and by running it, at commit `5bfa862`. Infrastructure used: PostgreSQL 16 and RabbitMQ on the audit machine.

## Headline

**V1 did not run as committed.** Fixed in the first V2 commit:

| Problem | Effect |
| --- | --- |
| Prisma schema declared a relation with no opposite side | No database client could be generated, so the API and worker could not start |
| Web pages imported the server package root (DNS, sockets) | `next build` failed on every page, including login |
| Worker imported functions from the wrong entry point | Worker would crash at startup |
| GitHub routes were called without a network function | Every live GitHub call would throw |
| `CONNECTION_ENCRYPTION_KEY` was not in `.env.example` or setup | Saving an AI key always returned 503 |
| Two worker tests checked replaced behaviour; lint had 2 errors | `npm test` and `npm run lint` failed |

## Claims in the V2 directive that the source does not support

- `docs/PHASE_2_4_GAP_ANALYSIS.md` and `docs/LIVE_TEST_CHECKLIST.md` are not in the repository or its history.
- **Citation verification**: no code exists.
- **Worker leases**: no code exists, only a heartbeat. Two workers could process the same run together.

If these exist on another machine or branch, they were never pushed here.

## Feature matrix (V1)

| Feature | State | Notes |
| --- | --- | --- |
| Registration, login, JWT | Implemented | Role was read from the token, so role changes applied only after re-login |
| Projects, tasks, runs, logs | Implemented | Owned by one user |
| Agents | **Security hole** | Global: any user could edit or delete any other user's agents |
| Tool registry | **Security hole** | Any user could turn off human approval for the whole installation |
| Approvals, rejection, resume | Implemented | |
| Cancellation | Implemented | |
| Job queue, retry, dead letter | Partial | A run with more attempts than the worker allows stayed `running` forever; tool retries never retried |
| Run step and token limits | Implemented | |
| Anthropic and OpenAI-compatible providers | Partial, needs live verification | No screen to add a key; OpenAI not selectable; 30 s timeout is short for real models |
| Encrypted AI connections | API only | No screen |
| GitHub App, repository selection, read-only tools | API only, needs live verification | No screen, including the setup page its callback redirects to |
| Web search (Tavily) | Needs live verification | |
| SSRF protection, secret redaction, rate limits | Implemented | |
| Workspaces, RBAC, invitations, audit trail | Missing | |
| Model routing, fallback, usage, budgets | Missing | |
| Planner, multi-agent runs | Missing | |
| Workflow engine, skills, MCP, plugins, browser, memory, knowledge | Missing | |

## Test coverage (V1)

61 shared, 27 API and 14 worker tests. There were no browser tests. All provider, GitHub and search tests use fake network responses, so none of them prove a live integration.

## Dependencies between missing modules

```
Workspaces + RBAC -> tool policies -> MCP -> plugins -> browser
                  -> usage -> budgets
Model router -> planner -> multi-agent -> workflow engine
Workspaces -> memory and knowledge
```
