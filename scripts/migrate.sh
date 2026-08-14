#!/usr/bin/env bash
set -euo pipefail

# Release database migration helper for Homelab Orchestrator.
#
# Usage:
#   DATABASE_URL="postgresql://..." ./scripts/migrate.sh
#
# This script is safe to run during a release or at container startup.
# It applies pending Prisma migrations, validates the resulting schema,
# and reports the current migration version.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
API_DIR="${PROJECT_ROOT}/apps/api"

log() {
  echo "[migrate] $*"
}

error() {
  echo "[migrate] ERROR: $*" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# Preconditions
# ---------------------------------------------------------------------------

if [ -z "${DATABASE_URL:-}" ]; then
  error "DATABASE_URL environment variable is required"
fi

if ! command -v pnpm >/dev/null 2>&1; then
  error "pnpm is required but not installed"
fi

# ---------------------------------------------------------------------------
# Apply migrations
# ---------------------------------------------------------------------------

cd "${API_DIR}"

log "Generating Prisma client..."
pnpm exec prisma generate

log "Applying pending migrations with 'prisma migrate deploy'..."
pnpm exec prisma migrate deploy

# ---------------------------------------------------------------------------
# Validate schema
# ---------------------------------------------------------------------------

log "Validating Prisma schema..."
pnpm exec prisma validate

# ---------------------------------------------------------------------------
# Check migration status
# ---------------------------------------------------------------------------

log "Checking migration status..."
STATUS_OUTPUT=$(pnpm exec prisma migrate status 2>&1 || true)
echo "${STATUS_OUTPUT}"

if echo "${STATUS_OUTPUT}" | grep -q "have not been applied yet"; then
  error "There are pending migrations after deploy — manual intervention required"
fi

if echo "${STATUS_OUTPUT}" | grep -qi "Database schema is out of date"; then
  error "Database schema is out of date — check migration history"
fi

# ---------------------------------------------------------------------------
# Report current migration version
# ---------------------------------------------------------------------------

LATEST_MIGRATION=$(ls -1 "${API_DIR}/prisma/migrations" | grep -E '^[0-9]{14}_' | sort | tail -n 1)
log "Latest local migration: ${LATEST_MIGRATION}"

log "Migration complete."
