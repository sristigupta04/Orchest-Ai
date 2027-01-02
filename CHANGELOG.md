# Changelog

## Unreleased (V2, phases 1 to 16)

### Added
- Change your password and end your other sessions in Settings.
- `ALLOW_SIGN_UP=false`: only invited people can make an account.
- `npm run admin` sets a new password or makes an account a platform admin.
- A fresh installation has one agent, so the first task works without the demo data.
- Container images and a Compose file for a whole server, with a [deployment guide](docs/DEPLOYMENT.md).
- `npm run test:e2e` plays the journey of a new user in a real browser. `npm run test:load` measures a running stack.
- CI on GitHub: lint, build, typecheck and tests.
- Security headers for the web app and the API. `TRUST_PROXY` for servers behind a proxy.
- Usage by provider, project, workflow, purpose and member, with average time per call.
- Monthly limits for one provider or one member, and warnings at 80% and 100%.
- Data retention for runs, chats and the audit trail. A filter for permission changes in the audit trail.
- Chat with one agent, with memory of the chat, tools, approvals, files and a stop button. Chats are private.
- Notifications for approvals, finished and failed runs, and schedules or connections that stopped working.
- Tasks page with search, filters and "Run again". Logs page for the whole workspace.
- Overview: runs per day and a list of first steps.
- Workflows: a visual editor with 15 kinds of steps, versions, schedules, signed webhooks, retry from the failed step, and 12 templates.
- Saved API keys for the "API" step. Each key is sent only to its own host.
- Memory: short notes about a person, project, workspace or agent. Agents can suggest notes, and a person accepts them.
- Knowledge: PDFs, text files and web pages that agents search and cite, by words and by meaning.
- `search_past_results`: agents find results of earlier tasks in the same project.
- `read_web_page`: agents read whole pages and PDFs, not just search extracts.
- `browser_read` and `browser_submit_form`: a separate browser per call for pages that need JavaScript, screenshots and approved forms.
- Lists of allowed and blocked websites per workspace.
- Files and screenshots on the run page.
- MCP servers: remote with or without sign-in, and local programs that the operator allows. Agents can use their tools.
- Plugins for Slack, Discord, Notion and Google Workspace. They are not tested with real accounts yet.
- Hourly checks of all connections.
- "Try" runs one integration tool by hand.
- Skills: reusable instructions with versions, tool needs, test runs, and import and export as `SKILL.md`.
- Tool gateway: one checkpoint for every tool call, with input and result checks, limits per hour, timeouts and a list of recent calls.
- Web search for recent news, with publication dates.
- Cloudflare Workers AI as the default provider, set with environment variables, and a counter for its free daily allowance.
- Workspaces, five roles, invitation links and an audit trail.
- Tool rules per workspace.
- Gemini, OpenRouter and custom OpenAI-compatible providers.
- Automatic model routing, fallbacks, usage records, entered prices and monthly budgets.
- Team runs: a plan that a person approves, parallel steps, and one combined answer.
- Screens for workspace, models, usage, AI connections and GitHub.
- Run leases and a recovery sweep for team runs.

### Changed
- The lead of a team checks a finished report fact by fact and gives it back word for word. Before, it often rewrote the report and dropped its sources and format.
- A new agent starts without tools. Before, every tool was selected.
- One model answer can have 8,192 tokens instead of 4,096. Long reports were cut off.
- Creating a task opens its run.
- Accessibility: 16 findings of an [audit](docs/ACCESSIBILITY.md) are fixed. Most were lost keyboard focus, errors hidden behind dialogs, and changes that screen readers did not hear.
- `GET /usage` returns `groups` instead of `byModel` and `byAgent`.
- Answers show headings, lists, tables and links. Images in answers are not loaded.
- Stopping a run also ends a model call that is in progress. Before, it waited for the answer.
- The menu is grouped. "Dashboard" is now "Overview".
- Dialogs keep the keyboard focus inside and give it back when they close. Form hints and errors are linked to their fields.
- Tools have limits per workspace and hour: 30 for web search, 300 for each GitHub tool.
- V1 agents are now built-in agents. Only the platform admin can edit them. Anyone who can create agents can copy them.
- `PATCH /tools/:name` needs the platform admin.
- `WORKER_CONCURRENCY` defaults to 3 instead of 1, and `LLM_TIMEOUT_MS` to 120000 instead of 30000.
- The Settings page shows your AI connections instead of environment variables, which runs did not use.

### Fixed
- A page that could not be opened, or an error from an MCP tool, no longer ends the run. The agent is told and can go on.
- One invalid tool input ended the whole run. The agent is now told and can correct it.
- API tests failed when `.env` held real keys.
- Agents did not know today's date, so they searched for old information and distrusted correct results.
- A search without results made the whole run fail.
- The project did not build, and the API and worker did not start.
- Any user could edit or delete any agent, and turn off tool approval for everyone.
- Runs could stay "running" forever after the worker gave up.
- Temporary tool failures were never retried.
- Answers cut off by the model's output limit looked complete.
