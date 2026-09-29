#!/usr/bin/env bash
# Ensure the scoped homelab-reader userpass user exists on OpenBao.
# Idempotent, safe to re-run. Source of truth for the password:
# /tmp/opencode/openbao-reader-password (scripts/bws-secrets.sh fetch).
#
# Why this script exists: the user used to be minted by hand, and the first
# destroy+deploy cycle silently removed it — every vault-read.sh call 403'd
# until it was recreated (2026-09-30). The bootstrap now calls the same
# logic; this script is the standalone/manual path.
set -euo pipefail

OPENBAO_IP="${1:-192.168.100.101}"
PW_FILE="${OPENBAO_READER_PW:-/tmp/opencode/openbao-reader-password}"
[[ -s "$PW_FILE" ]] || {
  echo "password file missing: $PW_FILE (run scripts/bws-secrets.sh fetch)" >&2
  exit 1
}

WORK=$(mktemp -d)
chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT

jq -n '{policy: "path \"secret/data/orchestrator/*\" { capabilities = [\"read\"] }"}' \
  > "$WORK/pol.json"
# rtrimstr keeps the password identical to what vault-read.sh sends
# (command substitution strips the trailing newline there).
jq -n --rawfile p "$PW_FILE" \
  '{password: ($p | rtrimstr("\n")), token_policies: ["homelab-reader"], token_ttl: "1h"}' \
  > "$WORK/user.json"

SSH_OPTS=(
  -o ConnectTimeout=10
  -o StrictHostKeyChecking=accept-new
  -o UserKnownHostsFile=/dev/null
  -o "ProxyCommand=ssh -i $HOME/.ssh/homeserver -W %h:%p root@192.168.1.156"
  -i "$HOME/.ssh/terraform-deploy"
  -o BatchMode=yes
)

R_POL="/tmp/.ensure-reader.$$.pol.json"
R_USER="/tmp/.ensure-reader.$$.user.json"
trap 'rm -rf "$WORK"; ssh "${SSH_OPTS[@]}" "deploy@${OPENBAO_IP}" "rm -f $R_POL $R_USER" 2>/dev/null || true' EXIT

scp -q "${SSH_OPTS[@]}" "$WORK/pol.json" "deploy@${OPENBAO_IP}:${R_POL}"
scp -q "${SSH_OPTS[@]}" "$WORK/user.json" "deploy@${OPENBAO_IP}:${R_USER}"

# Secrets travel as files (scp / -d @file) — never argv.
ssh "${SSH_OPTS[@]}" "deploy@${OPENBAO_IP}" bash -s <<REMOTE
set -euo pipefail
TOK=\$(sudo jq -r .root_token /home/deploy/.openbao/init-output.json)
# Enable the userpass mount if missing: configure-openbao.sh tries this but
# swallows failures with '|| true' — on 2026-09-30's instance the mount was
# absent entirely, and both user writes and logins 404'd/403'd.
if ! curl -fsSk -H "X-Vault-Token: \$TOK" https://localhost:8200/v1/sys/auth \
    | jq -e '.data | has("userpass/")' >/dev/null; then
  curl -fsSk -H "X-Vault-Token: \$TOK" -X POST \
    -d '{"type": "userpass"}' https://localhost:8200/v1/sys/auth/userpass
fi
curl -fsSk -H "X-Vault-Token: \$TOK" -X PUT -d @"$R_POL" \
  https://localhost:8200/v1/sys/policy/homelab-reader
curl -fsSk -H "X-Vault-Token: \$TOK" -X POST -d @"$R_USER" \
  https://localhost:8200/v1/auth/userpass/users/homelab-reader
rm -f "$R_POL" "$R_USER"
echo "READER-OK on ${OPENBAO_IP}"
REMOTE
