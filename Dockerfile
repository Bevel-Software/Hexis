# Stage 1: Install dependencies and build
FROM node:22-slim AS builder

RUN corepack enable && corepack prepare pnpm@10.33.3 --activate

WORKDIR /app

# Copy workspace config and lockfile
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./

# Copy package.json files for all workspace members so pnpm can resolve the
# lockfile before sources are copied. hexis-mcp is not shipped in this image,
# but its manifest keeps the workspace faithful to the lockfile and lets the
# licence-notices gate below resolve its dependency graph too.
COPY packages/shared/package.json packages/shared/
COPY packages/mcp-core/package.json packages/mcp-core/
COPY packages/hexis-mcp/package.json packages/hexis-mcp/
COPY packages/core-backend/package.json packages/core-backend/
COPY packages/core-frontend/package.json packages/core-frontend/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/

# Install dependencies (incl. devDependencies — the builder stage needs vite +
# tsc). NODE_ENV is unset at build time, so pnpm installs everything by default.
RUN pnpm install --frozen-lockfile

# Copy source code
COPY packages/shared/ packages/shared/
COPY packages/mcp-core/ packages/mcp-core/
COPY packages/core-backend/ packages/core-backend/
COPY packages/core-frontend/ packages/core-frontend/
COPY apps/server/ apps/server/
COPY apps/web/ apps/web/

# NOTE: the branch model is deliberately NOT a build arg any more. It used to
# have to be present during `vite build` because the values were substituted
# into the frontend bundle — which made the image deployment-specific and meant
# renaming a branch required a rebuild. The browser is now served them by
# `GET /api/config` at boot, so this image runs against any deployment and the
# runtime `environment:` block is the only place they are set.

# Build shared + core-backend (tsc → dist), then the SPA (Vite). `pnpm --filter`
# routes through pnpm's workspace binary links.
RUN pnpm --filter @bevel-software/platform-shared run build
RUN pnpm --filter @bevel-software/platform-mcp-core run build
RUN pnpm --filter @bevel-software/platform-core-backend run build
RUN pnpm --filter @bevel-software/web run build

# Third-party licence notices for the image. MIT/BSD/Apache all permit
# redistribution only if their copyright notice ships with the distribution,
# and Vite strips comments out of the bundle — so the notices are re-attached
# as a file here. Generated rather than copied in: the file is .gitignore'd
# because its content depends on which platform's optional binaries are
# installed, and this stage is the one that resolved them. Also fails the build
# outright on a denied licence (GPL/AGPL/…), so a bad dependency cannot ship.
COPY scripts/ scripts/
RUN node scripts/generate-license-notices.mjs

# Stage 2: Production image
FROM node:22-slim AS production

RUN corepack enable && corepack prepare pnpm@10.33.3 --activate

# git backs every workspace operation (clone/commit/push of the KB repo).
# ripgrep (`rg`) is what the agents' grep tool searches with; the server
# refuses to start without it (`ripgrep-version.ts`).
# tini is PID 1: the reaper. The server spawns git, MCP servers and the
# shell tool's commands; a grandchild that outlives its parent reparents to
# PID 1, and a node process there never reaps it — zombies accumulate until
# the host cannot fork (a self-hosted deployment reached ~4,500 tasks that
# way). The shipped compose files set `init: true` for the same reason, but a
# deployment built from this Dockerfile alone — a Coolify "Dockerfile" app, a
# hand-written compose — got no reaper. Baking it in means no deployment can
# forget it; `init: true` on top is harmless. (When both are present, Docker's
# own init takes PID 1 and this tini runs under it — the `-s` on the
# ENTRYPOINT registers it as a child subreaper for exactly that case, so it
# still reaps its subtree instead of warning on every boot.)
# util-linux is in the base image already; it is named for its `flock`, which
# every git command in a checkout runs under (see `kb-fs/git-dir.ts`).
RUN apt-get update && apt-get install -y --no-install-recommends \
      git ca-certificates tini ripgrep util-linux \
    && rm -rf /var/lib/apt/lists/*

# tsx runs the TypeScript server shell at runtime. It lives in apps/server's
# devDependencies, so pnpm only links it under apps/server/node_modules/.bin —
# installing it globally puts it on PATH regardless of the working directory.
RUN npm install -g tsx@4.21.0

WORKDIR /app

# Copy workspace config. mcp-core is a runtime dependency of core-backend
# (the shared MCP layer its dist imports); hexis-mcp stays out — it is the
# member-machine CLI, not part of this server.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY packages/mcp-core/package.json packages/mcp-core/
COPY packages/core-backend/package.json packages/core-backend/
COPY packages/core-frontend/package.json packages/core-frontend/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/

# Install production deps only — the runtime needs no devDependencies (tsx is
# installed globally above).
RUN pnpm install --frozen-lockfile --prod

# Compiled packages + their packaged assets. `coreMigrationsDir()` /
# `defaultKbTemplateDir()` / `agentGuideDir()` / `mcpAppDir()` /
# `defaultStarterPacksDir()` (src/assets.ts) resolve these relative to the
# package root, so the layout must mirror the source tree.
# Every folder assets.ts names must be copied here: a missing one is not found
# until the first request that reads it, and `agent-guide` is read while the
# tool list is built, so leaving it out took every agent surface down on the
# deployment (2026-10-06). `packaged-assets-ship.test.ts` checks this list
# against assets.ts.
COPY --from=builder /app/packages/shared/dist packages/shared/dist
COPY --from=builder /app/packages/mcp-core/dist packages/mcp-core/dist
COPY --from=builder /app/packages/core-backend/dist packages/core-backend/dist
COPY --from=builder /app/packages/core-backend/migrations packages/core-backend/migrations
COPY --from=builder /app/packages/core-backend/kb-template packages/core-backend/kb-template
COPY --from=builder /app/packages/core-backend/agent-guide packages/core-backend/agent-guide
COPY --from=builder /app/packages/core-backend/mcp-app packages/core-backend/mcp-app
COPY --from=builder /app/packages/core-backend/starter-packs packages/core-backend/starter-packs

# The server shell (tsx runs TypeScript directly) + the built SPA it serves.
COPY --from=builder /app/apps/server/src apps/server/src
COPY --from=builder /app/apps/web/dist apps/web/dist

# Attribution for every third-party package in the production graph, plus our
# own licence. Both must be present in the shipped image, not just the repo.
COPY --from=builder /app/THIRD-PARTY-NOTICES.md ./
COPY LICENSE ./

ENV NODE_ENV=production
ENV PORT=3001

# Bake the deployed commit sha into the image so `GET /api/health` can report
# it. `.git` is in .dockerignore, so the sha can't be read inside the build —
# it arrives as ONE build arg, SOURCE_COMMIT, the name Coolify gives the
# checked-out commit: CI passes `--build-arg SOURCE_COMMIT=<sha>`, Coolify
# appends `--build-arg SOURCE_COMMIT` to its compose build (with "Include
# SOURCE_COMMIT in build" enabled), and a manual build passes
# `$(git rev-parse HEAD)`. Unset, health reports 'unknown'.
#
# Baked under a DIFFERENT name on purpose. A runtime environment variable
# overrides an image ENV of the same name, and SOURCE_COMMIT is exactly the
# name a hosted deployment UI writes at runtime — the pass-through tried
# first was materialized as an EMPTY LITERAL that blanked the real value.
# GIT_SHA is a name nothing at runtime sets, so what the image owns stands.
ARG SOURCE_COMMIT
ENV GIT_SHA=$SOURCE_COMMIT

EXPOSE 3001

WORKDIR /app/apps/server
ENTRYPOINT ["/usr/bin/tini", "-s", "--"]
# node with tsx as its loader, NOT the `tsx` command. The command is a
# launcher that starts node as its child, so every signal went to the
# launcher first: it passes SIGTERM and SIGINT on, and dies of anything else.
# A SIGHUP (how an operator asks for the server-workers to be replaced one at
# a time, see docs/configuration.md) killed the launcher, tini saw its child
# gone, and the whole container stopped. Run this way, the process tini
# signals IS the server (the supervisor, with several server-workers), and
# the workers it forks inherit the loader.
CMD ["node", "--import", "/usr/local/lib/node_modules/tsx/dist/loader.mjs", "src/main.ts"]
