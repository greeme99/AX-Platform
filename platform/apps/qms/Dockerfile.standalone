# AX-QMS 단독 실행(Mode B) 및 컨테이너 배포용 멀티스테이지 Dockerfile.
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable
COPY package.json ./
COPY prisma ./prisma
COPY tsconfig.json nest-cli.json ./
COPY src ./src
RUN npm install --no-audit --no-fund \
  && npx prisma generate \
  && npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S qms && adduser -S qms -G qms
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/dist ./dist
USER qms
EXPOSE 4070
HEALTHCHECK --interval=15s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:4070/api/v1/health/live >/dev/null || exit 1
CMD ["node", "dist/main.js"]
