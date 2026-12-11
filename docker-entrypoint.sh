#!/bin/sh
set -e

echo "[rospin-deconturi] Applying versioned Prisma migrations (prisma migrate deploy)..."
npx prisma migrate deploy

echo "[rospin-deconturi] Running idempotent demo seed..."
npx tsx prisma/seed.ts

echo "[rospin-deconturi] Starting Next.js server..."
exec npm run start
