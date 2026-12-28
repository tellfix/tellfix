# One build stage for the whole monorepo, three runtime targets:
#   api     - the Hono backend (node dist/index.js)
#   migrate - one-shot `drizzle-kit migrate` (needs devDeps, so it reuses build)
#   web     - Caddy serving dashboard + widget.js, proxying the API
# Built and wired together by compose.yaml at the repo root.

FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

FROM base AS build
# Fetch against the lockfile alone so the dependency layer survives source edits.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm fetch --frozen-lockfile
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --offline
# Unset by default so the committed dashboard/.env.production applies;
# compose.yaml passes it through to point the dashboard at another host.
ARG VITE_API_URL
# Empty by default: dashboard/.env.production links the
# sign-in page to Tellfix's own terms and privacy policy, which don't cover a
# self-hosted copy. Set it to your own legal pages' base URL to show the line.
ARG VITE_LEGAL_URL=
# Self-hosters can supply their own help page or leave support links hidden.
ARG VITE_SUPPORT_URL=
# What the image ships, and the workspace packages those are built from.
RUN pnpm --filter "@tellfix/backend..." --filter "@tellfix/dashboard..." --filter "@tellfix/widget..." build
# Production-only node_modules for the API. dist is gitignored, so pnpm deploy
# would skip it - it is copied from the build output separately below.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm deploy --filter @tellfix/backend --prod --legacy /out

FROM build AS migrate
WORKDIR /app/backend
CMD ["pnpm", "db:migrate"]

FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS api
ENV NODE_ENV=production
ENV PORT=8787
WORKDIR /app/backend
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /app/backend/dist ./dist
# The bundled LocalStorage resolves dist/../../.storage, i.e. /app/.storage.
RUN mkdir -p /app/.storage && chown node:node /app/.storage
USER node
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=5s --retries=5 \
  CMD node -e "fetch('http://localhost:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/index.js"]

FROM caddy:2.11-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dashboard/dist /srv/app
# The script tag's files: widget.js loads widget-app.js on first open, and
# widget-app.js loads widget-capture-screenshot.js or widget-capture-record.js
# on first capture of that mode. widget-capture.js is for a page still running
# a widget.js from before that split.
COPY --from=build /app/widget/dist/widget.js /app/widget/dist/widget-app.js /app/widget/dist/widget-capture-screenshot.js /app/widget/dist/widget-capture-record.js /app/widget/dist/widget-capture.js /srv/app/
