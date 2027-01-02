# Roadmap

All 16 phases of the [V2 plan](V2_IMPLEMENTATION_PLAN.md) are built. This list holds what is open, most important first.

## Needs an account that only you have

| What | Steps |
| --- | --- |
| Anthropic, OpenAI, Gemini, OpenRouter | Create an API key, save it in **Settings**, press **Test**, run one task |
| Slack, Discord, Notion, Google Workspace | Follow [INTEGRATIONS.md](INTEGRATIONS.md), then try one reading and one writing tool |
| GitHub | Register a GitHub App, set the `GITHUB_*` variables, connect in **Settings** |
| A real server | Follow [DEPLOYMENT.md](DEPLOYMENT.md) with a domain and TLS |

## Before strangers use it

1. Move the sign-in token from browser storage to an HttpOnly cookie.
2. Send email: confirm addresses, reset passwords, deliver invitations and notifications.
3. Two-factor sign-in.
4. Keep rate limits in PostgreSQL, so that they survive a restart and count for several API servers.
5. Next.js 16 and Zod 4. They end most open findings of `npm audit`, but both need changes in the code.
6. An outside security test.
7. A test by people who use a screen reader, with NVDA and VoiceOver.

## Product

1. Repeat one failed step of a team run. Workflows can do this already.
2. A check of results against rules, for example "every number has a source".
3. Scheduled email with the results of a workflow.
4. Scanned PDFs. This needs text recognition.
5. Measure the answers of agents with a fixed set of questions after each change of a prompt or model.
6. Try the template "Repository review" after GitHub is connected.

## Only when it is needed

- `pgvector` above 500 documents per workspace
- Live updates over one open connection above a few hundred people at the same time
- OpenTelemetry when other systems must see the runs
