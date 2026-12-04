# Сборка из корня репозитория: docker build -f backend/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY backend/package.json backend/
COPY packages/api-client/package.json packages/api-client/
RUN pnpm install --frozen-lockfile --filter @minimis/backend...
COPY backend backend
RUN pnpm --filter @minimis/backend build && pnpm --filter @minimis/backend deploy --prod --legacy /out

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out .
COPY backend/migrations migrations
COPY backend/scripts scripts
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
