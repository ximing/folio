# syntax=docker/dockerfile:1
FROM node:22-slim AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@10.22.0 --activate
WORKDIR /app

FROM base AS deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/dto/package.json packages/dto/
COPY packages/api-client/package.json packages/api-client/
COPY packages/source-engine/package.json packages/source-engine/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/cli/package.json apps/cli/
COPY apps/mobile/package.json apps/mobile/
COPY apps/mobile/modules/apk-updater/package.json apps/mobile/modules/apk-updater/
RUN pnpm install --frozen-lockfile --filter=@folio/server...

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/dto packages/dto
COPY packages/source-engine packages/source-engine
COPY apps/server apps/server
RUN pnpm --filter @folio/dto build \
  && pnpm --filter @folio/source-engine build \
  && pnpm --filter @folio/server build

FROM base AS web-build
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/dto/package.json packages/dto/
COPY packages/api-client/package.json packages/api-client/
COPY packages/source-engine/package.json packages/source-engine/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/cli/package.json apps/cli/
COPY apps/mobile/package.json apps/mobile/
COPY apps/mobile/modules/apk-updater/package.json apps/mobile/modules/apk-updater/
RUN pnpm install --frozen-lockfile --filter=@folio/web...
COPY tsconfig.base.json ./
COPY packages/dto packages/dto
COPY apps/web apps/web
RUN pnpm --filter @folio/dto build \
  && pnpm --filter @folio/web build

FROM base AS prod-deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/dto/package.json packages/dto/
COPY packages/api-client/package.json packages/api-client/
COPY packages/source-engine/package.json packages/source-engine/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/cli/package.json apps/cli/
COPY apps/mobile/package.json apps/mobile/
COPY apps/mobile/modules/apk-updater/package.json apps/mobile/modules/apk-updater/
RUN pnpm install --frozen-lockfile --prod --filter=@folio/server...

FROM base AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=3026 \
    DATA_DIR=/data/folio
WORKDIR /app
RUN mkdir -p /data/folio
COPY --from=prod-deps /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages/dto ./packages/dto
COPY --from=prod-deps /app/packages/source-engine ./packages/source-engine
COPY --from=prod-deps /app/apps/server/package.json ./apps/server/package.json
COPY --from=prod-deps /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=build /app/packages/dto/dist ./packages/dto/dist
COPY --from=build /app/packages/source-engine/dist ./packages/source-engine/dist
COPY --from=build /app/packages/source-engine/sources/builtin.json ./packages/source-engine/sources/builtin.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/server/drizzle ./apps/server/drizzle
COPY --from=web-build /app/apps/web/dist ./apps/web/dist
EXPOSE 3026
CMD ["node", "apps/server/dist/index.js"]
