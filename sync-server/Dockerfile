# Build context is the repo root (see docker-compose.yml) so this can install
# the @nextnotes/shared workspace dependency correctly.
FROM node:22-alpine AS build
WORKDIR /workspace

RUN corepack enable

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY shared ./shared
COPY sync-server ./sync-server

RUN pnpm install --frozen-lockfile --filter @nextnotes/shared --filter @nextnotes/sync-server
RUN pnpm --filter @nextnotes/shared build
RUN pnpm --filter @nextnotes/sync-server build

FROM node:22-alpine
WORKDIR /app
RUN corepack enable

COPY --from=build /workspace/package.json /workspace/pnpm-workspace.yaml ./
# pnpm's node_modules is a workspace-root .pnpm store plus per-package
# symlinks into it - both are needed for module resolution to work here.
COPY --from=build /workspace/node_modules ./node_modules
COPY --from=build /workspace/shared ./shared
COPY --from=build /workspace/sync-server ./sync-server

WORKDIR /app/sync-server
EXPOSE 1234
CMD ["node", "dist/server.js"]
