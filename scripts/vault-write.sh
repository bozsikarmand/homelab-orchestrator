#!/usr/bin/env bash
#
# vault-write — write a secret value into OpenBao from a FILE (never argv).
# Infra-path writes (orchestrator/infra/*) need the root token: read on the
# OpenBao VM over SSH (post-deploy.sh pattern), sent as a header file.
#
# Usage: scripts/vault-write.sh <path-under-orchestrator> <file-with-value>
#   e.g. scripts/vault-write.sh infra/fde/gitlab-ce ~/.config/homelab/fde-keys/gitlab-ce.key
#
# Prints only the stored length (verification read-back).
set -euo pipefail

SUBPATH="${1:?usage: vault-write.sh <path-under-orchestrator> <file>}"
VALUE_FILE="${2:?usage: vault-write.sh <path-under-orchestrator> <file>}"

# path whitelist: no traversal, no absolute paths, single-value KV shape
[[ "$SUBPATH" =~ ^[a-z0-9/_-]+$ ]] || { echo "invalid path: $SUBPATH" >&2; exit 1; }
[[ "$SUBPATH" != *".."* ]] || { echo "invalid path: $SUBPATH" >&2; exit 1; }
[[ -s "$VALUE_FILE" ]] || { echo "value file missing or empty: $VALUE_FILE" >&2; exit 1; }

OPENBAO_ADDR="${OPENBAO_ADDR:-https://192.168.100.101:8200}"
OPENBAO_TOKEN_SSH_TARGET="${OPENBAO_TOKEN_SSH_TARGET:-deploy@192.168.100.101}"
SSH_PRIVATE_KEY_PATH="${SSH_PRIVATE_KEY_PATH:-$HOME/.ssh/terraform-deploy}"
SSH_JUMP_HOST="${SSH_JUMP_HOST:-192.168.1.156}"
SSH_BASTION_USER="${SSH_BASTION_USER:-root}"
SSH_BASTION_KEY_PATH="${SSH_BASTION_KEY_PATH:-$HOME/.ssh/terraform-deploy}"

SSH_OPTS=(
  -o ConnectTimeout=10
  -o StrictHostKeyChecking=accept-new
  -o UserKnownHostsFile=/dev/null
  -o BatchMode=yes
  -o IdentitiesOnly=yes
  -i "$SSH_PRIVATE_KEY_PATH"
)
if [[ -n "$SSH_JUMP_HOST" ]]; then
  SSH_OPTS+=(-o "ProxyCommand=ssh -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null -o IdentitiesOnly=yes -i $SSH_BASTION_KEY_PATH -W %h:%p $SSH_BASTION_USER@$SSH_JUMP_HOST")
fi

ROOT_TOKEN=$(ssh "${SSH_OPTS[@]}" "$OPENBAO_TOKEN_SSH_TARGET" \
  'jq -r .root_token /home/deploy/.openbao/init-output.json' 2>/dev/null)
[[ -n "$ROOT_TOKEN" && "$ROOT_TOKEN" != "null" ]] || { echo "could not read OpenBao root token" >&2; exit 1; }

WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
chmod 700 "$WORK"
printf 'X-Vault-Token: %s' "$ROOT_TOKEN" > "$WORK/hdr"
unset ROOT_TOKEN
python3 - "$VALUE_FILE" > "$WORK/body" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as fh:
    value = fh.read()
print(json.dumps({"data": {"value": value}}))
PY

curl -fsS -X POST -H @"$WORK/hdr" -H "Content-Type: application/json" \
  -d @"$WORK/body" \
  "$OPENBAO_ADDR/v1/secret/data/orchestrator/$SUBPATH" >/dev/null

LEN=$(curl -fsS -H @"$WORK/hdr" "$OPENBAO_ADDR/v1/secret/data/orchestrator/$SUBPATH" \
  | python3 -c "import sys,json; print(len(json.load(sys.stdin)['data']['data']['value']))")
echo "vault-write: orchestrator/$SUBPATH stored (length $LEN, verified)"
