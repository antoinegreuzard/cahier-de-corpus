FROM node:24.24.0-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY scripts/eslint/package.json ./scripts/eslint/package.json
COPY deploy/vercel/package.json ./deploy/vercel/package.json
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    npm ci --no-audit --no-fund
COPY next.config.ts tsconfig.json proxy.ts ./
COPY app ./app
COPY lib ./lib
COPY src ./src
COPY shared ./shared
COPY public ./public
COPY scripts/build.ts ./scripts/build.ts
ARG CAHIER_BACKEND_URL
ARG NEXT_PUBLIC_CAHIER_NAME
ARG PUBLIC_APP_ORIGIN
RUN npm run build

FROM node:24.24.0-bookworm-slim AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 API_PORT=3001 DATA_DIR=/data PRIVATE_MODE=true NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node scripts/eslint/package.json ./scripts/eslint/package.json
COPY --chown=node:node deploy/vercel/package.json ./deploy/vercel/package.json
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund && mkdir /data && chown node:node /data
COPY --chown=node:node --from=build /app/.next ./.next
COPY --chown=node:node next.config.ts ./
COPY --chown=node:node public ./public
COPY --chown=node:node server ./server
COPY --chown=node:node shared ./shared
COPY --chown=node:node scripts ./scripts
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "scripts/start.ts", "--production"]
