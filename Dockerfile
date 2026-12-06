FROM node:22.22.0-bookworm-slim AS build

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build \
    && npm prune --omit=dev

FROM node:22.22.0-bookworm-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    ERP_DB_PATH=/data/erp_database.sqlite

WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/server.ts ./server.ts
COPY --from=build --chown=node:node /app/types.ts ./types.ts
COPY --from=build --chown=node:node /app/db ./db
COPY --from=build --chown=node:node /app/utils ./utils
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/scripts/docker-setup-admin.mjs ./scripts/docker-setup-admin.mjs
COPY --from=build --chown=node:node /app/scripts/backup-now.mjs ./scripts/backup-now.mjs
COPY --from=build --chown=node:node /app/scripts/migrate-sqlite-to-postgres.mjs ./scripts/migrate-sqlite-to-postgres.mjs

RUN mkdir -p /data && chown node:node /data
USER node

EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "server.ts", "--lan"]
