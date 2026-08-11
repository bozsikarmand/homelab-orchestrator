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

# Install additional CA certificates into the system trust store so that
# tools like Terraform, Ansible, curl, and Node.js can verify Proxmox / OpenBao.
if [ -f /run/secrets/pve-ca.crt ]; then
  mkdir -p /usr/local/share/ca-certificates
  cp /run/secrets/pve-ca.crt /usr/local/share/ca-certificates/pve-ca.crt
  update-ca-certificates >/dev/null 2>&1 || true
fi
if [ -f /run/secrets/openbao-ca.crt ] && [ -s /run/secrets/openbao-ca.crt ]; then
  mkdir -p /usr/local/share/ca-certificates
  cp /run/secrets/openbao-ca.crt /usr/local/share/ca-certificates/openbao-ca.crt
  update-ca-certificates >/dev/null 2>&1 || true
fi

# Copy SSH key from bind mount (root-owned) to app user's home with correct permissions
if [ -f /run/secrets/ssh_key ]; then
  mkdir -p /home/app/.ssh
  chown app:app /home/app/.ssh
  chmod 700 /home/app/.ssh
  cp /run/secrets/ssh_key /home/app/.ssh/deploy_key
  chown app:app /home/app/.ssh/deploy_key
  chmod 600 /home/app/.ssh/deploy_key
  # Ensure a persistent known_hosts file exists so StrictHostKeyChecking=accept-new
  # can persist accepted host keys instead of ignoring them (MITM protection).
  touch /home/app/.ssh/known_hosts
  chown app:app /home/app/.ssh/known_hosts
  chmod 600 /home/app/.ssh/known_hosts
  export SSH_KEY_PATH=/home/app/.ssh/deploy_key
fi

# Fix workspace permissions
if [ -d "/data/tf-workspaces" ]; then
  chown -R app:app /data/tf-workspaces /data/backups 2>/dev/null || true
fi

# Ensure the app user can write .env for platform secret rotation
# while keeping the host group readable (usually the deploy user's group).
if [ -f "/opt/orchestrator/.env" ]; then
  chown app /opt/orchestrator/.env 2>/dev/null || true
  chmod 640 /opt/orchestrator/.env 2>/dev/null || true
fi

# Run Prisma migrations as app user
echo "Running database migrations..."
echo "DATABASE_URL=${DATABASE_URL:+set (hidden)}"
if [ "$NODE_ENV" = "production" ]; then
  echo "Using prisma migrate deploy (production mode)"
  su-exec app sh -c "cd /app/apps/api && DATABASE_URL=\"$DATABASE_URL\" pnpm exec prisma migrate deploy 2>&1" || \
    echo "Migration warning (non-fatal)"
else
  echo "Using prisma db push (development mode)"
  su-exec app sh -c "cd /app/apps/api && DATABASE_URL=\"$DATABASE_URL\" pnpm exec prisma db push --accept-data-loss 2>&1" || \
    echo "Migration warning (non-fatal)"
fi

echo "Starting API server..."
exec su-exec app "$@"
