# syntax=docker/dockerfile:1
# Agent HQ: ONE Railway service `hq` = NestJS hub + the built web app on the same origin.
#   docker build -t agent-hq .            (context = repo root)
#   railway up --service hq               (uses this file via /railway.json)
# On start: `prisma migrate deploy`, then the hub. The web build is bundled when apps/web exists;
# until then the hub serves a placeholder page and the full API.

FROM node:26-trixie-slim AS build
WORKDIR /repo
ENV CI=true
COPY . .
RUN npm ci --include-workspace-root \
 && npm run build -w @agent-hq/shared \
 && npm run build -w @agent-hq/hub \
 && mkdir -p /repo/web-dist \
 && if [ -f apps/web/package.json ]; then npm run build -w apps/web && cp -r apps/web/dist/. /repo/web-dist/; fi

FROM node:26-trixie-slim AS prod-deps
WORKDIR /repo
ENV CI=true
COPY . .
RUN npm ci --omit=dev --workspace @agent-hq/shared --workspace @agent-hq/hub --include-workspace-root

FROM node:26-trixie-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    FILES_DIR=/data/files \
    WEB_DIST_DIR=/app/web
WORKDIR /app
COPY --from=prod-deps /repo/node_modules ./node_modules
COPY --from=build /repo/package.json ./package.json
COPY --from=build /repo/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /repo/packages/shared/dist ./packages/shared/dist
COPY --from=build /repo/apps/hub/package.json /repo/apps/hub/prisma.config.ts ./apps/hub/
COPY --from=build /repo/apps/hub/prisma ./apps/hub/prisma
COPY --from=build /repo/apps/hub/dist ./apps/hub/dist
COPY --from=build /repo/web-dist ./web
# A Railway volume mounted at /data keeps shared files across deploys; keep it writable for `node`.
RUN mkdir -p /data/files && chown -R node:node /data
USER node
WORKDIR /app/apps/hub
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "run", "start:prod"]
