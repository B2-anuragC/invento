FROM node:24-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update -y && apt-get install -y openssl poppler-utils && rm -rf /var/lib/apt/lists/*

# Install from the repository lockfile; each application is an npm workspace.
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/admin/package.json ./apps/admin/
COPY apps/mobile/package.json ./apps/mobile/
COPY packages/shared/package.json ./packages/shared/
RUN npm ci --workspace @invento/api --workspace @invento/shared --include=dev

FROM deps AS build
COPY apps/api ./apps/api
COPY packages/shared ./packages/shared
RUN npm --workspace @invento/shared run build
RUN npm --workspace @invento/api run prisma:generate && npm --workspace @invento/api run build

FROM node:24-bookworm-slim AS runner
WORKDIR /app
RUN apt-get update -y && apt-get install -y openssl poppler-utils && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
ENV PORT=3000
ENV APP_API_PREFIX=api
# The app files belong to the unprivileged "node" user that runs the server.
COPY --from=build --chown=node:node /app /app
COPY apps/api/docker-entrypoint.sh /usr/local/bin/invento-entrypoint
RUN chmod 755 /usr/local/bin/invento-entrypoint && command -v setpriv && mkdir -p /app/uploads && chown node:node /app/uploads
WORKDIR /app/apps/api
EXPOSE 3000
# The entrypoint fixes ownership of the mounted upload disk, then runs
# `prisma migrate deploy` and the server as "node" (never as root).
CMD ["/usr/local/bin/invento-entrypoint"]
