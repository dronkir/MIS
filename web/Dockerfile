# Сборка из корня репозитория: docker build -f web/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY web/package.json web/
COPY packages/api-client packages/api-client
RUN pnpm install --frozen-lockfile --filter @minimis/web...
COPY web web
RUN pnpm --filter @minimis/web build

FROM caddy:2-alpine
COPY infra/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/web/dist /srv
