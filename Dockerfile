FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY prisma ./prisma
RUN pnpm prisma:generate
COPY tsconfig.json ./
COPY src ./src
RUN pnpm build && pnpm prune --prod

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    APP_ROLE=api \
    RUN_MIGRATIONS=false
RUN apk add --no-cache openssl \
    && addgroup -S mag \
    && adduser -S mag -G mag \
    && mkdir -p /data/raw \
    && chown -R mag:mag /data /app
COPY --from=build --chown=mag:mag /app/node_modules ./node_modules
COPY --from=build --chown=mag:mag /app/dist ./dist
COPY --from=build --chown=mag:mag /app/prisma ./prisma
COPY --from=build --chown=mag:mag /app/package.json ./package.json
COPY --chown=mag:mag docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
USER mag
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health/live').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
