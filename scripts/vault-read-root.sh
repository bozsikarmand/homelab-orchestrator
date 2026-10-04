#!/bin/bash
#
# vault-read-root — read a secret from OpenBao with the ROOT token
# (break-glass path). Required for the infra subtree after the reader-scope
# split (security-follow-ups #3): the scoped homelab-reader can only read
# orchestrator/platform/*; orchestrator/infra/* is root-only.
#
# Usage: scripts/vault-read-root.sh <path-under-orchestrator>
#   e.g. scripts/vault-read-root.sh infra/fde/gitlab-ce
#
# The root token is read ON the OpenBao VM over SSH (post-deploy.sh pattern)
# and never printed. The value goes to stdout — pipe it, do not echo it into
# transcripts.
set -euo pipefail

SUBPATH="${1:?usage: vault-read-root.sh <path-under-orchestrator>}"

[[ "$SUBPATH" =~ ^[a-z0-9/_-]+$ ]] || { echo "invalid path: $SUBPATH" >&2; exit 1; }
[[ "$SUBPATH" != *".."* ]] || { echo "invalid path: $SUBPATH" >&2; exit 1; }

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

WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
chmod 700 "$WORK"
{
  printf 'SP=%q\n' "$SUBPATH"
  cat <<'REMOTE'
set -euo pipefail
umask 077
ROOT_TOKEN=$(jq -r .root_token /home/deploy/.openbao/init-output.json)
[[ -n "$ROOT_TOKEN" && "$ROOT_TOKEN" != "null" ]] || { echo "could not read OpenBao root token" >&2; exit 1; }
HDRF=$(mktemp); trap "rm -f $HDRF" EXIT
printf 'X-Vault-Token: %s' "$ROOT_TOKEN" > "$HDRF"
unset ROOT_TOKEN
exec curl -fsSk --connect-timeout 10 -H @"$HDRF" \
  "https://localhost:8200/v1/secret/data/orchestrator/$SP" | jq -r '.data.data.value'
REMOTE
} > "$WORK/remote.sh"
chmod 600 "$WORK/remote.sh"

ssh "${SSH_OPTS[@]}" "$OPENBAO_TOKEN_SSH_TARGET" 'bash -s' < "$WORK/remote.sh"
