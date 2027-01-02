# Integrations

Every tool from an integration goes through the [tool gateway](ARCHITECTURE.md#tool-gateway-appsworkersrctool-gatewayts): limits, timeouts, approval and audit are the same as for built-in tools.

## What the states mean

| State | Proof behind it |
| --- | --- |
| Configured | The settings are saved. Nothing else is known |
| Authenticated | The service accepted the sign-in |
| Connected | OrchestAI read the list of tools from the server, or the account name from the service |
| Tested | A tool really answered |

Connections are checked again every hour while a worker runs. If a check fails, the tools are withdrawn, the reason is shown, and the check is repeated an hour later.

## MCP servers

Open **MCP servers** and press **Add server**. OrchestAI uses the official SDK (`@modelcontextprotocol/sdk`).

| Kind | Who can add it | Notes |
| --- | --- | --- |
| Remote, for the workspace | Owners and admins | Streamable HTTP |
| Remote, personal | Everyone who can create agents | Works only in runs started by that person. The results are visible to everyone who can see the run |
| Program on the server | Owners and admins | Only programs that the operator lists in `MCP_LOCAL_SERVERS_FILE`. Nobody can type a command in the app |

Sign-in: none, access token, own header, or OAuth with automatic client registration.

Every tool needs approval until an owner or admin confirms that it only reads. The server's own claim is shown but does not count. If the server changes the description or input of a tool, the confirmation is removed and older approvals stop working.

Example for `MCP_LOCAL_SERVERS_FILE`:

```json
{ "mcpServers": { "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/srv/shared"] } } }
```

A local program gets only the environment variables listed in its entry and a few basic ones such as `PATH`. It runs with the rights of the API and worker, without a sandbox, so list only programs you trust.

## Plugins

Owners and admins connect plugins under **Integrations**. The key is checked at the service before it is saved, and stored encrypted.

| Plugin | Reads | Changes (always with approval) | Needs |
| --- | --- | --- | --- |
| Slack | List public channels | Send a message | Bot token with `channels:read` and `chat:write` |
| Discord | - | Send a message to one channel | Webhook address |
| Notion | Search and read pages | Create a page | Integration token, and pages shared with it |
| Google Workspace | Calendar, Gmail, Drive | Create an event, send an email | An OAuth client in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Redirect address: `<WEB_URL>/integrations/callback` |

When a new version of a plugin asks for more, its tools stop until an admin accepts the version.

GitHub is connected per person under **Settings**. Web search (Tavily) has one key for the whole server.

## What was tested with the real service

| Integration | State on 2027-01-01 |
| --- | --- |
| Cloudflare Workers AI, Tavily | Used with real accounts |
| MCP over HTTP and as a local program | Used with the official reference servers, run on the same machine. An agent called a trusted tool, and another one after approval |
| MCP with OAuth | Used with the example server of the SDK: registration, sign-in, token, tool call |
| A public MCP server on the internet | Not tested |
| Slack, Discord, Notion, Google Workspace | Not tested with real accounts. Tests use recorded request and answer formats |
| GitHub | Not tested. It needs a registered GitHub App |
