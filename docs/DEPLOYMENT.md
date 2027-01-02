# Deployment

This guide runs OrchestAI on one Linux server with Docker. It was tried out in a clean Docker installation: build, first start, first account, a run, and backup with restore. It was not tried on a public server with a domain and TLS.

## What runs

| Container | Task | Reachable from |
| --- | --- | --- |
| `web` | The screens | `127.0.0.1:3000`, through your proxy |
| `api` | REST API | `127.0.0.1:4000`, through your proxy |
| `worker` | Runs agents, teams and workflows. Contains Chromium | Nothing |
| `migrate` | Updates the database, then ends | Nothing |
| `postgres` | All data, including files | Nothing |
| `rabbitmq` | Job queue | Nothing |

Plan for 2 CPUs and 4 GB of memory, and about 15 GB of disk for the images and the build. This is an estimate, not a measured minimum.

## First start

1. Point two names to your server, for example `app.example.com` and `api.example.com`.
2. Create `.env.production` in the repository root. Git ignores it.

   ```bash
   cat > .env.production <<END
   POSTGRES_PASSWORD=$(openssl rand -hex 24)
   RABBITMQ_PASSWORD=$(openssl rand -hex 24)
   AUTH_SECRET=$(openssl rand -hex 32)
   CONNECTION_ENCRYPTION_KEY=$(openssl rand -base64 32)
   WEB_URL=https://app.example.com
   API_URL=https://api.example.com
   TRUST_PROXY=172.16.0.0/12
   CLOUDFLARE_ACCOUNT_ID=
   CLOUDFLARE_API_TOKEN=
   TAVILY_API_KEY=
   END
   chmod 600 .env.production
   ```

3. Fill in the Cloudflare and Tavily values. Without them the app starts, but each person must connect an own AI account, and web search is off.
4. Save a copy of `CONNECTION_ENCRYPTION_KEY` away from the server. Saved AI keys and plugin keys cannot be read without it.
5. Build and start:

   ```bash
   docker compose -f infra/docker/docker-compose.app.yml --env-file .env.production up -d --build
   ```

6. Set up the proxy (next section), open `https://app.example.com` and create the first account at once. **The first account becomes the admin of the installation.** After that, only people with an invitation can make an account.

`API_URL` is built into the web image. Build again when you change it.

## Proxy with TLS

OrchestAI does not do TLS itself. With [Caddy](https://caddyserver.com) the whole configuration is:

```
app.example.com {
    reverse_proxy 127.0.0.1:3000
}
api.example.com {
    reverse_proxy 127.0.0.1:4000
}
```

`TRUST_PROXY` tells the API which addresses may say who the real client is. Containers see the proxy of the host under an address of the Docker network, so `172.16.0.0/12` fits a default Docker installation. Without it, all people share one rate limit.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `ALLOW_SIGN_UP` | `false` here, `true` in development | `true` lets anyone make an account, and use your shared Cloudflare account |
| `WORKER_TARGET` | `worker-browser` | `worker` builds a smaller image without Chromium. The browser tools are then off |
| `WORKER_CONCURRENCY` | `3` | Runs at the same time per worker |
| `BROWSER_NO_SANDBOX` | `true` | Chromium cannot start its own sandbox in a normal container. The container is the boundary |
| `WEB_PORT`, `API_PORT` | `3000`, `4000` | Ports on the host |

All other variables are in [`.env.example`](../.env.example). Add those you need to `x-server-env` in the Compose file.

## Backups

PostgreSQL holds everything except the keys in `.env.production`. Back up both, and keep them in different places.

```bash
docker compose -f infra/docker/docker-compose.app.yml --env-file .env.production exec -T postgres pg_dump -U orchestai -Fc orchestai > orchestai-$(date +%F).dump
```

Restore replaces the current data. Stop the programs first:

```bash
docker compose -f infra/docker/docker-compose.app.yml --env-file .env.production stop api worker web
```

```bash
docker compose -f infra/docker/docker-compose.app.yml --env-file .env.production exec -T postgres pg_restore -U orchestai -d orchestai --clean --if-exists --single-transaction < orchestai-2027-01-31.dump
```

```bash
docker compose -f infra/docker/docker-compose.app.yml --env-file .env.production start api worker web
```

The queue needs no backup. The worker looks for team and workflow runs that lost their job. A single run that was queued when RabbitMQ lost its data stays queued: cancel it, then use **Run again**.

## Updates

1. Make a backup.
2. Get the new version with `git pull`.
3. Run the same `up -d --build` command. `migrate` changes the database first. The API and the worker start only when it succeeded.

A worker gets two minutes to finish its current step. Another start of the worker continues what is left.

To go back, check out the old version **and** restore the backup. Migrations have no way back.

## Account help

OrchestAI sends no email. Invitations are links that you pass on yourself. When someone loses their password, set a new one. The command prints it and ends all sessions of the account:

```bash
docker compose -f infra/docker/docker-compose.app.yml --env-file .env.production exec api node apps/api/dist/cli/admin.js reset-password ana@example.com
```

`make-admin` in place of `reset-password` makes an account a platform admin.

## Watching it

- `https://api.example.com/health` says that the API runs. `/health/ready` also checks the database and the queue, and answers 503 when one is missing. Let your monitoring call the second one.
- **System status** in the app shows the worker and the queue.
- All programs write one JSON object per line to the container log, without keys and passwords.

## More than one server

Several workers can run at the same time. Give each an own `WORKER_ID`, so that **System status** shows them apart. The API can run more than once, but each copy counts its rate limits alone. PostgreSQL can be any managed PostgreSQL. No extension is needed.

## Before you let people in

- [ ] TLS works, and ports 3000 and 4000 are not open to the internet
- [ ] `ALLOW_SIGN_UP` is `false`
- [ ] The first account is yours
- [ ] A restore from a backup worked once
- [ ] `CONNECTION_ENCRYPTION_KEY` is saved somewhere else
- [ ] The Cloudflare token can only use Workers AI, and a token limit is set under **Models**
- [ ] You read the known gaps in [SECURITY.md](SECURITY.md)
