#!/bin/sh
set -e

if [ -z "${SESSION_SECRET:-}" ]; then
  if [ "${ROSPIN_LOCAL_DEMO_AUTO_SECRET:-false}" = "true" ]; then
    echo "[rospin-deconturi] Generating ephemeral 256-bit local demo SESSION_SECRET (set SESSION_SECRET explicitly for persistent sessions or non-local deployments)..."
    SESSION_SECRET="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
    export SESSION_SECRET
  else
    echo "[rospin-deconturi] ERROR: SESSION_SECRET is required when ROSPIN_LOCAL_DEMO_AUTO_SECRET is not true." >&2
    exit 1
  fi
fi

echo "[rospin-deconturi] Applying versioned Prisma migrations (prisma migrate deploy)..."
npx prisma migrate deploy

echo "[rospin-deconturi] Running idempotent demo seed..."
npx tsx prisma/seed.ts

echo "[rospin-deconturi] Starting Next.js server..."
exec npm run start
