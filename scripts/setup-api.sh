#!/bin/bash
#
# Drive the orchestrator setup wizard over its loopback REST API.
# Run ON the orchestrator VM. All inputs come from environment variables —
# never from command-line interpolation — so secrets and special characters
# are safe by construction.
#
# Required env:
#   SETUP_ADMIN_NAME, SETUP_ADMIN_EMAIL, SETUP_ADMIN_PASSWORD, SETUP_ORG_NAME
#   SETUP_PVE_ENDPOINT, SETUP_PVE_TOKEN_ID, SETUP_PVE_TOKEN_SECRET
# Optional:
#   API_URL (default http://127.0.0.1:3003)
#
set -euo pipefail

API="${API_URL:-http://127.0.0.1:3003}"

for var in SETUP_ADMIN_NAME SETUP_ADMIN_EMAIL SETUP_ADMIN_PASSWORD SETUP_ORG_NAME SETUP_PVE_ENDPOINT SETUP_PVE_TOKEN_ID SETUP_PVE_TOKEN_SECRET; do
  [[ -n "${!var:-}" ]] || { echo "MISSING ENV: $var" >&2; exit 1; }
done

# The deploy's final compose recreate restarts the API container; this script
# may start before it listens. Wait for readiness first (up to 5 minutes).
READY=000
for _ in $(seq 1 60); do
  READY=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$API/health/live" 2>/dev/null || echo 000)
  [[ "$READY" == "200" ]] && break
  sleep 5
done
[[ "$READY" == "200" ]] || { echo "API did not become ready on $API (last=$READY)" >&2; exit 1; }

post() {
  # The freshly started API can be sluggish: retry each step on non-200.
  local http code attempt
  for attempt in 1 2 3 4 5 6; do
    http=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API$1" -H 'Content-Type: application/json' -d "$2" || true)
    code=$?
    if [[ "$http" == "200" ]]; then
      return 0
    fi
    echo "setup step $1 attempt $attempt: http=$http, retrying in 10s..." >&2
    sleep 10
  done
  echo "SETUP STEP FAILED: $1 (http=$http)" >&2
  exit 1
}

post /api/setup/welcome '{}'
post /api/setup/provider "$(python3 - <<'PYEOF'
import json, os
print(json.dumps({
    "type": "PROXMOX",
    "name": "Proxmox VE",
    "credentials": {
        "endpoint": os.environ["SETUP_PVE_ENDPOINT"],
        "tokenId": os.environ["SETUP_PVE_TOKEN_ID"],
        "tokenSecret": os.environ["SETUP_PVE_TOKEN_SECRET"],
        "insecureTls": False,
    },
}))
PYEOF
)"
post /api/setup/email '{"skip":true}'
post /api/setup/admin "$(python3 - <<'PYEOF'
import json, os
print(json.dumps({
    "name": os.environ["SETUP_ADMIN_NAME"],
    "email": os.environ["SETUP_ADMIN_EMAIL"],
    "password": os.environ["SETUP_ADMIN_PASSWORD"],
    "orgName": os.environ["SETUP_ORG_NAME"],
}))
PYEOF
)"
post /api/setup/security '{}'
post /api/setup/complete '{}'

sleep 2
curl -s "$API/api/setup/status" | grep -q '"isComplete":true' || { echo "SETUP DID NOT COMPLETE" >&2; exit 1; }
echo "SETUP-OK"
