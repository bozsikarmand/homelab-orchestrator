#!/bin/sh
set -e

# Run Prisma migrations on startup
echo "Running database migrations..."
cd /app && npx prisma db push --skip-generate --accept-data-loss 2>/dev/null || \
  npx prisma migrate deploy 2>/dev/null || \
  echo "No pending migrations"

echo "Starting API server..."
exec "$@"
