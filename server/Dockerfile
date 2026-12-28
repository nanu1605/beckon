# Beckon's server. Built from the root of the repository, because the messages are defined in shared/:
#   docker build --file server/Dockerfile --tag beckon-server .
FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS packages
WORKDIR /beckon/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
ENV NODE_ENV=production
WORKDIR /beckon/server
COPY --from=packages /beckon/server/node_modules node_modules
COPY shared/protocol /beckon/shared/protocol
COPY shared/actions /beckon/shared/actions
COPY shared/generated/typescript /beckon/shared/generated/typescript
COPY server/package.json ./
COPY server/data data
COPY server/migrations migrations
COPY server/prompts prompts
COPY server/src src
ARG BECKON_BUILD=unknown
ENV BECKON_BUILD=$BECKON_BUILD
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8080/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/main.ts"]
