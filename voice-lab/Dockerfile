# The voice test as one container (spec 6.2). It is built from the repository root, because the tool
# reads the action list in shared/:
#
#   docker build --file voice-lab/Dockerfile .

# node:26-slim as it was on 25 December 2026: Node.js 26.15.1 on Debian 13. The digest keeps every
# build on exactly this one.
FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base
WORKDIR /app/voice-lab
COPY shared/actions /app/shared/actions
COPY voice-lab/*.json voice-lab/*.yaml ./
COPY voice-lab/prompts prompts
COPY voice-lab/src src

FROM base AS build
# No package here needs to run a program of its own while it is installed, so none may.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY voice-lab/scripts scripts
COPY voice-lab/web web
RUN node scripts/build-web.ts
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM base
COPY --from=build /app/voice-lab/node_modules node_modules
COPY --from=build /app/voice-lab/dist/web dist/web
# The one place the tool writes to. A new volume takes over its owner from here.
RUN mkdir /data && chown node:node /data
ENV NODE_ENV=production LAB_HOST=0.0.0.0 LAB_DATA=/data
USER node
EXPOSE 8787
# The lightest way to ask: it runs on the same processor core whose delays are being measured.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD ["node", "-e", "require('http').get('http://127.0.0.1:8787/api/health', (r) => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"]
CMD ["node", "src/relay/main.ts"]
