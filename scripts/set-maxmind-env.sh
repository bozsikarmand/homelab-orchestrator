#!/usr/bin/env bash
# Write MAXMIND_ACCOUNT_ID + MAXMIND_LICENSE_KEY into the orchestrator
# VM's /opt/orchestrator/.env (idempotent: replaces in place if the line
# already exists, appends otherwise) and recreates the api container so
# the values land in process.env for the next run of refresh-geoip.
#
# Run this on the dev machine — values cross via base64 so no shell
# quoting headaches with weird characters.
#
# Usage:
#   export MAXMIND_ACCOUNT_ID=...
#   export MAXMIND_LICENSE_KEY=...
#   ./scripts/set-maxmind-env.sh
#
# Optional env (defaults match the rest of the homelab):
#   SSH_KEY  ($HOME/.ssh/terraform-deploy)
#   BASTION  (root@192.168.1.156)
#   ORCH     (deploy@192.168.100.100)

set -euo pipefail

: "${MAXMIND_ACCOUNT_ID:?Set MAXMIND_ACCOUNT_ID in your shell first}"
: "${MAXMIND_LICENSE_KEY:?Set MAXMIND_LICENSE_KEY in your shell first}"

SSH_KEY="${SSH_KEY:-$HOME/.ssh/terraform-deploy}"
BASTION="${BASTION:-root@192.168.1.156}"
ORCH="${ORCH:-deploy@192.168.100.100}"

ACCOUNT_B64=$(printf %s "$MAXMIND_ACCOUNT_ID"  | base64 -w0)
KEY_B64=$(printf %s    "$MAXMIND_LICENSE_KEY" | base64 -w0)

ssh -i "$SSH_KEY" \
    -o IdentitiesOnly=yes \
    -o ProxyJump="$BASTION" \
    -o StrictHostKeyChecking=accept-new \
    -o LogLevel=ERROR \
    "$ORCH" \
    "ACCOUNT_B64='$ACCOUNT_B64' KEY_B64='$KEY_B64' bash -s" <<'REMOTE'
set -euo pipefail
ENV_FILE=/opt/orchestrator/.env
ACCOUNT=$(printf %s "$ACCOUNT_B64" | base64 -d)
KEY=$(printf %s "$KEY_B64" | base64 -d)

upsert() {
    local k=$1 v=$2
    # Use python for safe escaping of replacement value (license keys
    # can contain '/' or '&' that confuse sed).
    if sudo grep -q "^${k}=" "$ENV_FILE"; then
        sudo python3 -c "
import sys, pathlib, re
p = pathlib.Path('$ENV_FILE')
key = sys.argv[1]; val = sys.argv[2]
text = p.read_text()
text = re.sub(rf'^{re.escape(key)}=.*$', f'{key}={val}', text, count=1, flags=re.M)
p.write_text(text)
" "$k" "$v"
    else
        printf '%s=%s\n' "$k" "$v" | sudo tee -a "$ENV_FILE" >/dev/null
    fi
}

upsert MAXMIND_ACCOUNT_ID  "$ACCOUNT"
upsert MAXMIND_LICENSE_KEY "$KEY"

cd /opt/orchestrator
XDG_RUNTIME_DIR=/run/user/$(id -u) podman compose up -d --force-recreate api 2>&1 | tail -3

# Wait for the recreated api container to be ready, then confirm env.
# `podman compose up` returns before the entrypoint finishes; poll up
# to ~15s instead of a fixed sleep so we don't flag a false negative.
for i in $(seq 1 15); do
    if XDG_RUNTIME_DIR=/run/user/$(id -u) podman exec homelab-api true 2>/dev/null; then break; fi
    sleep 1
done
count=$(XDG_RUNTIME_DIR=/run/user/$(id -u) podman exec homelab-api sh -c 'env | grep -c "^MAXMIND_"' 2>/dev/null || echo 0)
printf '\nMAXMIND_* env vars visible in homelab-api: %s/2\n' "$count"
[ "$count" = "2" ] && echo "OK" || echo "WARN: re-check with: podman exec homelab-api env | grep MAXMIND_"
REMOTE

echo "Done."
