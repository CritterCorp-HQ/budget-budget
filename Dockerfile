# syntax=docker/dockerfile:1

FROM node:24-alpine AS base
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/

# --- Build the web app --------------------------------------------------------
FROM base AS web
RUN pnpm install --frozen-lockfile
COPY . .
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
COPY packages/core packages/core
COPY apps/server apps/server
COPY --from=web /app/apps/web/dist apps/web/dist

# Declared late so a new version doesn't invalidate the cached layers above.
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}

USER node
WORKDIR /app/apps/server
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" > /dev/null || exit 1
CMD ["node", "src/main.ts"]
