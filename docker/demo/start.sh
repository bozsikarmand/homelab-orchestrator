#!/bin/sh
# Reviewer demo entrypoint: one container runs the same topology as the
# e2e-tests CI job, plus an optional seed step.
#
#   Proxmox stub   127.0.0.1:18006  (apps/web/e2e/proxmox-stub.mjs)
#   OpenBao stub   127.0.0.1:18200  (apps/web/e2e/openbao-stub.mjs)
#   API            0.0.0.0:3001     (apps/api/dist)
#   Web            0.0.0.0:8080     (vite preview, proxies /api to the API)
#
# Nothing here talks to real infrastructure. Browsing the marketplace,
# settings, audit log and jobs works; actually deploying a service requires
# a real Proxmox host (and OpenTofu, SSH, DNS) and will fail in this demo.
set -eu
cd /app

node apps/web/e2e/proxmox-stub.mjs &
node apps/web/e2e/openbao-stub.mjs &

echo "demo: applying database migrations"
(cd apps/api && pnpm exec prisma migrate deploy)

# Point the API's secret-store config at the OpenBao stub (same row the CI
# e2e job inserts). The token is a fixed stub value, not a credential.
echo "demo: pointing secrets.openbao at the OpenBao stub"
(cd apps/api && echo "INSERT INTO \"system_config\" (id, key, value, encrypted, \"createdAt\", \"updatedAt\") VALUES (gen_random_uuid()::text, 'secrets.openbao', '{\"url\":\"http://127.0.0.1:18200\",\"token\":\"demo-stub-token\"}', false, now(), now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, encrypted = false;" \
  | pnpm exec prisma db execute --stdin)

node apps/api/dist/index.js &
API_PID=$!

pnpm --filter @homelab/web exec vite preview --host 0.0.0.0 --port 8080 --strictPort &
WEB_PID=$!

trap 'kill $API_PID $WEB_PID 2>/dev/null; exit 0' INT TERM

if [ "${DEMO_SEED:-true}" = "true" ]; then
  node scripts/demo-seed.mjs || echo "demo: seed failed (see above); the setup wizard is still usable"
else
  echo "demo: DEMO_SEED=false, open the web UI to run the setup wizard yourself"
fi

# Exit (and let the container restart policy decide) when the API stops.
wait $API_PID
