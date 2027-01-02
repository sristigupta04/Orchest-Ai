# One file for the three programs. Build from the repository root:
#   docker build -f infra/docker/Dockerfile --target api -t orchestai-api .
# The full image already has OpenSSL, which the database client needs.
ARG NODE_IMAGE=node:22-bookworm
ARG BROWSER_IMAGE=mcr.microsoft.com/playwright:v1.66.1-noble

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run db:generate
RUN npm run build:server

FROM build AS build-web
# The browser calls this address, so it must be reachable from outside. It becomes part of the build.
ARG NEXT_PUBLIC_API_URL
RUN test -n "$NEXT_PUBLIC_API_URL" || (echo "Set the build argument NEXT_PUBLIC_API_URL" && exit 1)
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_TELEMETRY_DISABLED=1
RUN npm run build -w @orchestai/web

FROM ${NODE_IMAGE} AS base
WORKDIR /app
ENV NODE_ENV=production

FROM base AS server
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages/shared ./packages/shared
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/apps/api ./apps/api
COPY --from=build --chown=node:node /app/apps/worker ./apps/worker

FROM server AS api
ENV API_HOST=0.0.0.0 API_PORT=4000
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:4000/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/api/dist/server.js"]

FROM server AS worker
USER node
CMD ["node", "apps/worker/dist/main.js"]

# The same worker with Chromium, for pages that need JavaScript, forms and screenshots. About 2 GB larger.
FROM ${BROWSER_IMAGE} AS worker-browser
WORKDIR /app
RUN ln -s "$(ls -d /ms-playwright/chromium-*/chrome-linux*/chrome | head -1)" /usr/local/bin/chromium && chromium --version
COPY --from=server --chown=pwuser:pwuser /app ./
ENV NODE_ENV=production BROWSER_EXECUTABLE_PATH=/usr/local/bin/chromium
USER pwuser
CMD ["node", "apps/worker/dist/main.js"]

FROM base AS web
COPY --from=build-web --chown=node:node /app/package.json ./
COPY --from=build-web --chown=node:node /app/node_modules ./node_modules
COPY --from=build-web --chown=node:node /app/packages/shared ./packages/shared
COPY --from=build-web --chown=node:node /app/apps/web ./apps/web
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
WORKDIR /app/apps/web
CMD ["node", "/app/node_modules/next/dist/bin/next", "start", "-p", "3000", "-H", "0.0.0.0"]
