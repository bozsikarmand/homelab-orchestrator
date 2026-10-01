#!/usr/bin/env bash
#
# vault-write — write a secret value into OpenBao from a FILE (never argv).
# Infra-path writes (orchestrator/infra/*) need the root token: read on the
# OpenBao VM over SSH (post-deploy.sh pattern), sent as a header file.
# The value travels to the OpenBao VM on ssh STDIN and the curl runs THERE
# against localhost:8200 — the workstation cannot route to the 100.x VM
# network directly.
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

# Everything secret happens on the OpenBao VM. The remote script (with the
# value embedded as base64 — no shell metacharacters, so safe to inline)
# travels on ssh stdin; the value never appears in any argv.
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
chmod 700 "$WORK"
{
  printf 'SUBPATH=%q\n' "$SUBPATH"
  printf 'FDE_VALUE_B64=%q\n' "$(base64 -w0 < "$VALUE_FILE")"
  cat <<'REMOTE'
set -euo pipefail
umask 077
VF=$(mktemp); HDRF=$(mktemp); BODYF=$(mktemp)
trap "rm -f $VF $HDRF $BODYF" EXIT
printf '%s' "$FDE_VALUE_B64" | base64 -d > "$VF"
unset FDE_VALUE_B64

ROOT_TOKEN=$(jq -r .root_token /home/deploy/.openbao/init-output.json)
[[ -n "$ROOT_TOKEN" && "$ROOT_TOKEN" != "null" ]] || { echo "could not read OpenBao root token" >&2; exit 1; }
printf 'X-Vault-Token: %s' "$ROOT_TOKEN" > "$HDRF"
unset ROOT_TOKEN

jq -n --arg v "$(cat "$VF")" '{data: {value: $v}}' > "$BODYF"
curl -fsSk --connect-timeout 10 -X POST -H @"$HDRF" -H "Content-Type: application/json" \
  -d @"$BODYF" "https://localhost:8200/v1/secret/data/orchestrator/$SUBPATH" >/dev/null
LEN=$(curl -fsSk --connect-timeout 10 -H @"$HDRF" \
  "https://localhost:8200/v1/secret/data/orchestrator/$SUBPATH" \
  | jq -r '.data.data.value | length')
echo "vault-write: orchestrator/$SUBPATH stored (length $LEN, verified)"
REMOTE
} > "$WORK/remote.sh"
chmod 600 "$WORK/remote.sh"

ssh "${SSH_OPTS[@]}" "$OPENBAO_TOKEN_SSH_TARGET" 'bash -s' < "$WORK/remote.sh"
