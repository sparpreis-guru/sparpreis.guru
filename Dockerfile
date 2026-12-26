FROM node:24-bookworm-slim AS base

WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps

RUN npm install --global corepack@latest && corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
RUN corepack install && pnpm install --frozen-lockfile

FROM base AS builder

RUN npm install --global corepack@latest && corepack enable

COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build
# Standalone tracing can retain Turbopack's hashed SQLite alias without the
# canonical package name required by our unbundled database scripts. Restore
# that name using the exact package installed from the lockfile.
RUN sqlite_package="$(realpath --relative-to=/app/node_modules node_modules/better-sqlite3)" && \
    mkdir -p ".next/standalone/node_modules/$sqlite_package" && \
    cp -R node_modules/better-sqlite3/. ".next/standalone/node_modules/$sqlite_package/" && \
    if [ ! -e .next/standalone/node_modules/better-sqlite3 ]; then \
      ln -sfn "$sqlite_package" .next/standalone/node_modules/better-sqlite3; \
    fi
RUN rm -f public/direct-connections.db

FROM base AS runner

ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN mkdir -p data && chown node:node data

COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/lib/database ./lib/database
COPY --from=builder --chown=node:node /app/scripts/check-database.cjs ./scripts/check-database.cjs
COPY --from=builder --chown=node:node /app/scripts/database-maintenance.cjs ./scripts/database-maintenance.cjs
COPY --from=builder --chown=node:node /app/scripts/migrate-database.cjs ./scripts/migrate-database.cjs
COPY --from=builder --chown=node:node /app/scripts/prepare-database.cjs ./scripts/prepare-database.cjs
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Exercise the deployed scripts and native SQLite binding in the final image,
# using a disposable database rather than the production data directory.
RUN test_dir="$(mktemp -d)" && \
    export DATABASE_PATH="$test_dir/connection-cache.db" && \
    node scripts/prepare-database.cjs && \
    node scripts/check-database.cjs && \
    rm -rf "$test_dir"

EXPOSE 3000
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
