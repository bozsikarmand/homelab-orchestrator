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
echo "DATABASE_URL=${DATABASE_URL:+set (hidden)}"
cd /app/apps/api && DATABASE_URL="$DATABASE_URL" pnpm exec prisma db push --accept-data-loss 2>&1 || \
  echo "Migration warning (non-fatal)"
cd /app

# Fix workspace permissions
if [ -d "/data/tf-workspaces" ]; then
  PERMS=$(stat -c %a /data/tf-workspaces 2>/dev/null || echo "700")
  if [ "$PERMS" != "700" ]; then
    chmod 700 /data/tf-workspaces
    echo "WARNING: Fixed permissions on /data/tf-workspaces (was $PERMS, now 700)"
  fi
fi

echo "Starting API server..."
exec "$@"
