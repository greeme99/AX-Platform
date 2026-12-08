# syntax=docker/dockerfile:1
# AX-QMS API 이미지(DEC-QMS-WEB-041). 빌드 컨텍스트는 platform/ 루트다. 사용법은 infra/qms/README.md.
#   docker build -f apps/qms/Dockerfile --build-arg GIT_SHA=... --build-arg CONTRACT_VERSION=... -t ax/qms-api:<sha> .
# 같은 이미지가 마이그레이션 1회성 작업(prisma migrate deploy)도 맡는다.
FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/* && corepack enable
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile --filter @ax/qms... \
 && pnpm --filter @ax/auth build \
 && pnpm --filter @ax/qms exec prisma generate \
 && pnpm --filter @ax/qms build

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data/documents && chown -R node:node /data
ARG GIT_SHA=unknown
ARG CONTRACT_VERSION=unknown
LABEL org.opencontainers.image.title="ax-qms-api" org.opencontainers.image.revision="$GIT_SHA" ax.qms.contract="$CONTRACT_VERSION"
ENV NODE_ENV=production PORT=4070 DOCUMENT_STORAGE_DIR=/data/documents QMS_BUILD=$GIT_SHA
# ponytail: devDependencies(prisma CLI)까지 통째로 복사해 이미지가 크다. 업그레이드 경로: pnpm deploy --prod + 마이그레이션 전용 이미지 분리.
COPY --from=build --chown=node:node /src /app
WORKDIR /app/apps/qms
USER node
VOLUME ["/data/documents"]
EXPOSE 4070
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4070)+'/api/v1/health/live').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]
