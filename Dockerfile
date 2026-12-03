# syntax=docker/dockerfile:1

# Base images are pinned by digest (the tag is only for humans and Dependabot, which moves both),
# so what ends up in an image that runs as root on the host can't change under us (ADR 0025).
FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS base
# Node 25+ no longer ships Corepack, so it is installed explicitly.
RUN npm install --global corepack && corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/updater/package.json apps/updater/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/

# --- Tools the updater needs -----------------------------------------------------
FROM docker:29-cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25 AS docker-cli
# cosign verifies the signature of every image the updater is about to use. Pinned by digest (the
# multi-arch index of the official image, itself signed by the Sigstore project), not downloaded
# by a script at build time. ci.yml signs with the same cosign release (cosign-release there).
FROM ghcr.io/sigstore/cosign/cosign:v3.1.6@sha256:7d08ec40d6f6fd9ced81a498c367ee6d4dd90d73218f58a791f78661bdbef769 AS cosign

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
# Docker CLI + Compose and cosign for the updater service (same image, different command).
# Static binaries; the app process never uses them and has no Docker socket.
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose \
     /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=cosign /ko-app/cosign /usr/local/bin/cosign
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
