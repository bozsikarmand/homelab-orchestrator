#!/usr/bin/env bash
# F-P5-006: apply all Prisma migrations to a throwaway Postgres and validate
# that the resulting schema matches the committed schema.prisma.
set -euo pipefail

CONTAINER_NAME="homelab-migration-test-$$"
POSTGRES_PASSWORD="testmigrate"
DATABASE_URL="postgresql://postgres:${POSTGRES_PASSWORD}@localhost:5433/homelab_test"

cleanup() {
  echo "INFO: Cleaning up test container..."
  podman stop "${CONTAINER_NAME}" >/dev/null 2>&1 || true
  podman rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "=== Starting throwaway PostgreSQL for migration test ==="
podman run -d --name "${CONTAINER_NAME}" \
  -e POSTGRES_PASSWORD="${POSTGRES_PASSWORD}" \
  -p 5433:5432 \
  postgres:16-alpine >/dev/null

# Wait for Postgres to be ready
for i in {1..30}; do
  if podman exec "${CONTAINER_NAME}" pg_isready -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "=== Generating Prisma client ==="
pnpm --filter @homelab/api exec prisma generate

echo "=== Applying all migrations ==="
DATABASE_URL="${DATABASE_URL}" pnpm --filter @homelab/api exec prisma migrate deploy

echo "=== Validating deployed schema matches schema.prisma ==="
if DATABASE_URL="${DATABASE_URL}" pnpm --filter @homelab/api exec prisma migrate diff \
  --from-url "${DATABASE_URL}" \
  --to-schema-datamodel apps/api/prisma/schema.prisma \
  --exit-code; then
  echo "=== Migration test passed ==="
else
  echo "ERROR: Deployed schema does not match schema.prisma" >&2
  exit 1
fi
