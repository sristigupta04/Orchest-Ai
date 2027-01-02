# Security

## Access

- Each project, agent, run, approval, tool rule and usage record belongs to a workspace.
- All checks are in `apps/api/src/services/access.ts`. Something in a workspace you are not in returns 404. Something your role does not allow returns 403.
- The web app hides controls your role cannot use. That is only for convenience. The API decides.
- The user is read from the database on every request, so role changes and deleted accounts apply at once.

| Role | Can |
| --- | --- |
| owner | Everything, including deleting the workspace |
| admin | Manage people, tools, models and approvals. Cannot create or remove owners |
| member | Create projects, agents and tasks. Cannot approve |
| approver | Approve or reject. Cannot create work |
| viewer | Read |

The **platform admin** (the first account) also controls built-in agents and the tool rules that apply to every workspace.

## Accounts

- The first account becomes the platform admin. With `ALLOW_SIGN_UP=false`, everyone after that needs an invitation for exactly their email address. Everybody with an account can create a team and invite people to it, so an invited person can invite others.
- Changing the password needs the current one and ends all other sessions. **Settings** can also end them without a new password.
- Every request checks the account in the database, so an ended session stops at once.
- There are at most 20 tries per minute and address for signing in, making an account and changing a password.
- The seed does not create the demo account with its public password when `NODE_ENV=production`.

## Browser protection

- The web app sends a content policy: no frames around it, no plugins, and requests only to its own address and the API. Inline scripts are allowed, because Next.js needs them for pages that are built in advance.
- API answers are never cached and cannot be shown as a page.

## Secrets

- AI keys and GitHub tokens are encrypted with AES-256-GCM. The API returns only the last four characters of a key.
- A run uses the keys of the person who started it. It never uses the keys of another member or of the project owner.
- Cloudflare is the one exception: when `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are set on the server, everyone who can sign in uses that account and shares its free allowance. Keep `ALLOW_SIGN_UP=false` on a server that strangers can reach, above all with a paid plan. Use a token that can only use Workers AI.
- In production the API refuses to start with a short or placeholder `AUTH_SECRET`.
- Losing `CONNECTION_ENCRYPTION_KEY` makes saved keys unreadable. Back it up.

## Agents and tools

- A tool that needs approval never runs before a person approves it. The rules are checked again after approval, so a tool blocked in the meantime does not run. Only the approved input runs.
- Tools that change something outside OrchestAI always need approval and are never repeated automatically.
- A run loses its tools when the person who started it is removed from the workspace or can no longer create tasks.
- Each tool has a limit per workspace and hour. Deleting a project also removes its calls from that count.
- Every tool call is in the audit trail with the person, agent, approver and outcome, but without its input or result.
- Workspace rules can make platform rules stricter, never looser.
- No agent in a team starts before the plan is approved.
- Tool results and the results of other agents are marked as data in the prompt. This lowers the risk of prompt injection but does not remove it. Approvals are the real protection.
- A skill never gives an agent a new tool. An agent without a tool that the skill needs is not offered the skill.
- Imported skills start private and switched off. OrchestAI never stores or runs scripts from them. Read the text before you share a skill, because agents follow it.
- The GitHub tools are read-only.
- MCP servers are strangers: every tool needs approval until an admin confirms that it only reads, a changed tool loses that confirmation, results are size-limited and marked as data, and addresses in private networks are blocked unless `ALLOW_LOCAL_MCP_SERVERS=true`. Local programs come only from the operator's file and run without a sandbox.
- Keys of plugins and MCP servers are encrypted and never returned. A sign-in code works once, for the person who started it, and for 10 minutes.
- Provider and tool requests cannot reach private network addresses, unless `ALLOW_LOCAL_AI_ENDPOINTS=true` is set for local AI servers.

## Web pages and the browser

- Agents may open only addresses from the task, from search results or from pages they opened. Otherwise hidden text in a page could make an agent send private data away inside an address. A site that the task names is open as a whole, without query strings.
- Every request and every redirect is checked: no private networks, and the website rules of the workspace.
- Each browser call starts a new browser without cookies, downloads or the keys of the worker. The browser has no network of its own. All its requests go through the same checks, and it has the same limits for size and time.
- While reading, only requests that read are let through. A page cannot send a form, a message or tracking data.
- Sending a form always needs approval of the exact address and values. Passwords, files, payment fields and checks for humans are refused.
- Hidden text is dropped. Typical orders to an AI are marked with a warning. This finds common cases, not all.
- Website rules apply to pages, also in frames. Images and scripts of an allowed page can come from other public sites.

## Memory and knowledge

- A note about a person is visible only to that person. Its text is not written to the audit trail. Runs that this person starts can repeat it, and the workspace can read those runs.
- Agents cannot change what other runs get: they only suggest notes.
- Passages from documents are outside content. Agents are told to treat them as data.
- Runs find only documents of their own project and documents for all projects.
- The text of a document and each search question go to Cloudflare to create vectors.

## Workflows

- Publishing fails while an agent, tool, key or schedule is missing. Every run uses the published version it started with.
- Steps use the same checks as agents: tool rules, approvals, limits, website rules and budgets.
- A webhook needs a signature over the time and the exact body. A wrong signature and an unknown workflow get the same answer. The same delivery starts only one run.
- Scheduled and webhook runs act for the person who published the workflow. They stop when that person loses the right to start tasks.
- A saved API key is encrypted and is sent only to the host it was saved for. Requests that change something need approval.
- Results of earlier steps are marked as data for the next model.

## Limits, history and retention

- A workspace can limit tokens and cost per month, for everything, for one provider and for one member. The check is before each call, so parallel calls can go slightly over.
- Document search reports no tokens, so these limits do not stop it.
- The audit trail has a filter for changes to permissions and limits: roles, invitations, tool rules, website rules, keys, plugins, MCP servers, budgets, schedules and webhooks.
- Only owners can set how long history stays. The worker then deletes finished runs, chats and audit entries in small batches, once per minute. Work that is still running or waiting for approval stays.
- Usage records stay, because budgets and reports need them. They hold no text. Notifications are deleted after 90 days.
- Owners can shorten how long the audit trail is kept. If that is a problem for you, copy the `AuditEvent` table to a system that they cannot change.

## Chats and notifications

- Only the person who started a chat can read it. It is not in lists, logs, statistics or the search for past results.
- There is one exception: people who decide approvals can open a chat message that asked for an approval. They see that message, the answer and the tool calls, not the rest of the chat. A tool input can repeat earlier parts of the chat.
- Model calls of chats count in Usage.
- A notification goes only to members of its workspace. Approval notifications go to roles that may decide.
- Answers never load images and never run HTML. An image address in an answer could send private text to another site.

## Known gaps

- An agent that reads private data and the web in the same run can still be misled. Give such agents few tools, and keep approvals on.

- The sign-in token is in browser storage. A script that gets into the page could read it.
- OrchestAI sends no email. So nobody has proved that an address is theirs, and a lost password needs the person who runs the server.
- No two-factor sign-in.
- `npm audit` reports 7 findings (checked 2027-01-02) from four packages. None was shown to be usable against OrchestAI, but nobody outside has checked that:
  - `postcss` inside Next.js 15: reads only our own style files, while building. The fix is Next.js 16.
  - `deepmerge-ts` and `effect` inside the Prisma command line tool: read only our own configuration. No fixed Prisma 6 exists.
  - Zod 3 can use much memory on very large lists. The API refuses bodies above 1 MB, or 12.5 MB for a document from a signed-in member, and that limits the effect. The fix is Zod 4.
- Rate limits are per client address and kept in memory, so they reset when the API restarts and are not shared between API servers.
