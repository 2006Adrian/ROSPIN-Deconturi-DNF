FROM node:22-bookworm-slim AS base

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
RUN npm run build

FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN mkdir -p /var/lib/rospin/attachments

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/package-lock.json ./package-lock.json
COPY --from=builder /app/next.config.ts ./next.config.ts
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/src/shared/contracts ./src/shared/contracts
# OCR engine files loaded from disk at runtime (E13): worker script, models and their licences
COPY --from=builder /app/src/modules/ocr/worker ./src/modules/ocr/worker
COPY --from=builder /app/src/modules/ocr/assets ./src/modules/ocr/assets
COPY --from=builder /app/assets ./assets
COPY --from=builder /app/scripts/smoke-pdf-fonts.mjs ./scripts/smoke-pdf-fonts.mjs
COPY --from=builder /app/scripts/smoke-ocr-docker.mjs ./scripts/smoke-ocr-docker.mjs
COPY --from=builder /app/scripts/backup-reconcile-storage.ts ./scripts/backup-reconcile-storage.ts
COPY --from=builder /app/src/infrastructure/storage/local-disk-storage.provider.ts ./src/infrastructure/storage/local-disk-storage.provider.ts
COPY --from=builder /app/docker-entrypoint.sh ./docker-entrypoint.sh

# Strip CRLF in case the script came from a Windows checkout made before .gitattributes existed.
RUN sed -i 's/\r$//' ./docker-entrypoint.sh && chmod +x ./docker-entrypoint.sh

EXPOSE 3000

ENTRYPOINT ["./docker-entrypoint.sh"]
