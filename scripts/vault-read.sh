#!/bin/bash
# vault-read — read an orchestrator secret with the scoped userpass user
# instead of the root token. The root token stays break-glass; daily reads
# go through homelab-reader (policy: read on secret/data/orchestrator/*,
# 1h token TTL). Runs the curls ON the openbao VM via the tir jump, so it
# works with or without the workstation wg tunnel. Prints the value — it
# appears on YOUR terminal only.
#
# Usage: scripts/vault-read.sh <key>   e.g. scripts/vault-read.sh grafana_admin_password
set -euo pipefail

KEY="${1:?usage: vault-read.sh <key>}"
SECRETS_DIR="${SECRETS_DIR:-/tmp/opencode}"
PW_FILE="$SECRETS_DIR/openbao-reader-password"

[[ -s "$PW_FILE" ]] || { echo "reader password missing: $PW_FILE (fetch it via bws-secrets.sh)" >&2; exit 1; }

ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null \
  -o ProxyCommand="ssh -i $HOME/.ssh/homeserver -W %h:%p root@192.168.1.156" \
  -i "$HOME/.ssh/terraform-deploy" -o BatchMode=yes deploy@192.168.100.101 \
  "TOK=\$(curl -fsSk -X POST https://localhost:8200/v1/auth/userpass/login/homelab-reader \
      -d '{\"password\":\"$(cat "$PW_FILE")\"}' | jq -r '.auth.client_token') && \
   exec curl -fsSk -H \"X-Vault-Token: \$TOK\" \
     https://localhost:8200/v1/secret/data/orchestrator/platform/$KEY | jq -r '.data.data.value'"
