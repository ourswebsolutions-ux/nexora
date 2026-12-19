# One build, three runtime images:
#   server — api, worker and migrations (same image, different command). Also carries the built web
#            app in /app/web, which the api serves itself in local mode (WEB_DIR).
#   web    — Caddy on a VPS: HTTPS, the static web app, and /api proxied to the api
#   backup — MySQL's own client tools plus the backup and restore scripts (infra/docker/backup)
# Build from the repository root: docker build -f infra/docker/Dockerfile --target server .

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
COPY packages/db/prisma packages/db/prisma
COPY packages/db/prisma.config.ts packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
COPY packages/vault/package.json packages/vault/
RUN npm ci --no-audit --no-fund
COPY . .
ENV NEXT_PUBLIC_DATA_SOURCE=api
RUN npm run build -w @nexora/server && npm run build -w @nexora/web

FROM node:22-bookworm-slim AS server
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY packages/db/package.json packages/db/
COPY packages/db/prisma packages/db/prisma
COPY packages/db/prisma.config.ts packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/vault/package.json packages/vault/
# Production dependencies of the server and the db package (Prisma CLI for migrate deploy).
RUN npm ci --omit=dev --no-audit --no-fund -w @nexora/server -w @nexora/db --include-workspace-root=false \
  && npm cache clean --force
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/web/out web
# Uploaded ad media (a volume in compose.yml); owned by the unprivileged user.
RUN mkdir -p /app/media && chown node:node /app/media
USER node
EXPOSE 4000
CMD ["node", "apps/server/dist/main.api.js"]

FROM caddy:2 AS web
COPY infra/docker/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/out /srv

# age (https://age-encryption.org) for encrypted backups (BACKUP_AGE_RECIPIENT). Built from source;
# Go checks the module against its public checksum database.
FROM golang:1.24-bookworm AS age
ARG AGE_VERSION=v1.2.1
RUN CGO_ENABLED=0 GOBIN=/out go install filippo.io/age/cmd/age@${AGE_VERSION}

FROM mysql:8.4 AS backup
# tar for the uploaded media; mysqldump and mysql come with the image.
RUN microdnf install -y tar && microdnf clean all
COPY --from=age /out/age /usr/local/bin/age
COPY infra/docker/backup/nexora-backup infra/docker/backup/nexora-backup-loop infra/docker/backup/nexora-restore /usr/local/bin/
RUN chmod 0755 /usr/local/bin/nexora-backup /usr/local/bin/nexora-backup-loop /usr/local/bin/nexora-restore
ENTRYPOINT []
CMD ["nexora-backup-loop"]

