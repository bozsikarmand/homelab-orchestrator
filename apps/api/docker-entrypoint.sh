#!/bin/sh
set -e

# Build DATABASE_URL from components if not explicitly set
if [ -z "$DATABASE_URL" ] && [ -n "$POSTGRES_PASSWORD" ]; then
  ENCODED_PW=$(node -e "process.stdout.write(encodeURIComponent(process.env.POSTGRES_PASSWORD))")
  DB_USER="${POSTGRES_USER:-orchestrator}"
  DB_HOST="${POSTGRES_HOST:-postgres}"
  DB_PORT="${POSTGRES_PORT:-5432}"
  DB_NAME="${POSTGRES_DB:-homelab_orchestrator}"
  export DATABASE_URL="postgresql://${DB_USER}:${ENCODED_PW}@${DB_HOST}:${DB_PORT}/${DB_NAME}"
fi

# Run Prisma migrations on startup
echo "Running database migrations..."
cd /app && npx prisma db push --accept-data-loss 2>&1 || \
  echo "Migration warning (non-fatal)"

echo "Starting API server..."
exec "$@"
