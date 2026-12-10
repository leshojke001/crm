# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @crm/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @crm/shared build && pnpm --filter @crm/api build \
 && pnpm --filter @crm/api deploy --prod --legacy /out

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:3000/api/v1/health || exit 1
# migrations: docker compose runs `node dist/src/db/migrate.cli.js` in a one-off container
CMD ["node", "dist/src/main.js"]
