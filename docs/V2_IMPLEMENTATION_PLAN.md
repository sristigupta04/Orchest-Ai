# V2 implementation plan

Each phase ships only when its migration, API, screen and tests work together. Progress is in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

| # | Phase | Depends on |
| --- | --- | --- |
| 1 | Audit and baseline repair | - |
| 2 | Security hardening | 1 |
| 3 | Workspaces, roles, invitations, audit trail | 2 |
| 4 | Model gateway, routing, usage and budgets | 3 |
| 5 | Planner | 4 |
| 6 | Multi-agent runs, parallel steps | 5 |
| 7 | Tool gateway: schema checks, rate limits, timeouts | 3 |
| 8 | Skills | 3 |
| 9 | MCP client and registry | 7 |
| 10 | Plugins | 9 |
| 11 | Browser tools | 7 |
| 12 | Memory and knowledge (pgvector) | 3 |
| 13 | Visual workflow engine | 6, 7 |
| 14 | Remaining product screens and templates | each phase |
| 15 | Observability and analytics | 4 |
| 16 | Production readiness | all |

## Design decisions

- **No new services.** The API, worker, RabbitMQ and PostgreSQL stay as they are.
- **A team run is a parent run with child runs.** It reuses the existing logs, leases, approvals, budgets and cancellation.
- **The plan is approved through the existing approval inbox.** No agent in a team starts before a person approves the plan.
- **Shared V1 agents become built-in agents.** Everyone could already see them. Now only the platform admin can change them, and anyone can copy them.
- **Estimated cost needs a price you enter.** The product ships no price list or model scores, because they would be guesses.
- **The mock provider is never a silent fallback.**
