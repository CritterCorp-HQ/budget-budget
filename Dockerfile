# syntax=docker/dockerfile:1

FROM node:24-alpine AS base
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/updater/package.json apps/updater/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/

# --- Build the web app --------------------------------------------------------
FROM base AS web
RUN pnpm install --frozen-lockfile
# Only what the web build reads (it imports server types, which are erased), so a server-only
# change keeps this stage cached.
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/web apps/web
RUN pnpm --filter @budget-budget/web build

# --- Runtime ------------------------------------------------------------------
# The server runs its TypeScript sources directly (Node type stripping, ADR 0002),
# so there is no server build step. Workspace packages must stay outside
# node_modules for that to work, hence the plain workspace layout.
FROM base AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    WEB_DIST=/app/apps/web/dist
RUN pnpm install --prod --frozen-lockfile --filter "@budget-budget/server..." \
    && pnpm store prune
# Docker CLI + Compose for the updater service (same image, different command).
# Static binaries; the app process never uses them and has no Docker socket.
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker:29-cli /usr/local/libexec/docker/cli-plugins/docker-compose \
     /usr/local/libexec/docker/cli-plugins/docker-compose
COPY packages/core packages/core
COPY apps/updater apps/updater
COPY apps/server apps/server
COPY --from=web /app/apps/web/dist apps/web/dist

# Declared late so a new version doesn't invalidate the cached layers above.
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}
# History and release notes for the updater, written by CI (apps/updater/scripts/release-info.ts).
# Optional: package.json only makes the COPY succeed when there is no release-info.json.
COPY package.json release-info.json* /app/release/

USER node
WORKDIR /app/apps/server
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" > /dev/null || exit 1
CMD ["node", "src/main.ts"]
