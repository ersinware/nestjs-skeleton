# syntax=docker/dockerfile:1.19

FROM node:26.13.0-alpine@sha256:8996bb5821d62a8fd9bb27c1cb07462f3fdce6e47d640c6a881ead0b064ce216 AS base
WORKDIR /app
RUN apk --no-cache upgrade && apk add --no-cache libc6-compat tini
ENTRYPOINT ["/sbin/tini", "--"]

FROM base AS dependencies
RUN chown 1000:1000 /app
USER 1000:1000
COPY package.json package-lock.json ./

FROM dependencies AS build-deps
ENV CI=true
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm ci

FROM build-deps AS development
ENV CI=false
COPY .swcrc nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
EXPOSE 3000
CMD ["npm", "run", "start:dev"]

FROM build-deps AS builder
COPY .swcrc nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM base AS migration
# Drizzle's config imports ./src/core/config. Use the compiled modules for that path.
RUN ln -s dist/src src
USER 10001:10001
ENV HOME=/tmp/migration
RUN mkdir -m 0700 "$HOME"
COPY --from=build-deps --chown=0:0 --chmod=a=rX /app/node_modules ./node_modules
COPY --from=builder --chown=0:0 --chmod=a=rX /app/dist/src ./dist/src
COPY package.json drizzle.config.ts ./
COPY --chown=0:0 --chmod=a=rX infrastructure/config.json ./infrastructure/
COPY --chown=0:0 --chmod=a=rX infrastructure/script/db/bootstrap-db-roles.mjs infrastructure/script/db/apply-db-grants.mjs ./infrastructure/script/db/
COPY drizzle/*.sql ./drizzle/
COPY drizzle/meta/_journal.json ./drizzle/meta/
CMD ["sh", "-c", "npm run db:migrate && npm run db:grants:apply"]

FROM dependencies AS prod-deps
ENV CI=true
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm ci --omit=dev --ignore-scripts

FROM base AS production
USER 1000:1000
ENV NODE_ENV=production
COPY --from=prod-deps --chown=0:0 --chmod=a=rX /app/node_modules ./node_modules
COPY --from=builder --chown=0:0 --chmod=a=rX --exclude=*.cli.js --exclude=*.cli.js.map /app/dist/src ./dist/src
EXPOSE 3000
# Probe the application independently of its dependencies.
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD wget -q --tries=1 --spider http://127.0.0.1:3000/api/health/live || exit 1
CMD ["node", "dist/src/main.js"]
