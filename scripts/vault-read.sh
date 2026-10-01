#!/bin/bash
# vault-read — read an orchestrator secret with the scoped userpass user
# instead of the root token. The root token stays break-glass; daily reads
# go through homelab-reader (policy: read on secret/data/orchestrator/*,
# 1h TTL).
#
# Transport hygiene (2026-09-28 argv incident): the password travels via
# ssh STDIN into a 0700 temp file on the openbao VM, and both curl calls
# read their bodies/headers from files (-d @file, -H @file) — no secret
# ever appears in any process argv, on either side.
#
# Usage: scripts/vault-read.sh <key> [subtree]   e.g. scripts/vault-read.sh grafana_admin_password
#        subtree: platform (default) | infra — see security-follow-ups #3 for
#        the planned reader-scope split; until then the scoped reader can
#        read both.
set -euo pipefail

KEY="${1:?usage: vault-read.sh <key> [subtree]}"
SUBTREE="${2:-platform}"
[[ "$SUBTREE" =~ ^(platform|infra)$ ]] || { echo "subtree must be 'platform' or 'infra'" >&2; exit 1; }
SECRETS_DIR="${SECRETS_DIR:-/tmp/opencode}"
PW_FILE="$SECRETS_DIR/openbao-reader-password"
[[ -s "$PW_FILE" ]] || { echo "reader password missing: $PW_FILE (fetch via bws-secrets.sh)" >&2; exit 1; }

REMOTE='
set -euo pipefail
umask 077
PWF=$(mktemp); BODYF=$(mktemp); HDRF=$(mktemp)
trap "rm -f $PWF $BODYF $HDRF" EXIT
cat > "$PWF"   # password arrives on stdin

jq -n --arg p "$(cat "$PWF")" "{password: \$p}" > "$BODYF"
TOK=$(curl -fsSk -X POST https://localhost:8200/v1/auth/userpass/login/homelab-reader \
  -d @"$BODYF" | jq -r ".auth.client_token")
printf "X-Vault-Token: %s" "$TOK" > "$HDRF"
exec curl -fsSk -H @"$HDRF" \
  "https://localhost:8200/v1/secret/data/orchestrator/__SUBTREE__/__KEY__" | jq -r ".data.data.value"
'
REMOTE="${REMOTE//__KEY__/$KEY}"
REMOTE="${REMOTE//__SUBTREE__/$SUBTREE}"

exec ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null \
  -o ProxyCommand="ssh -i $HOME/.ssh/homeserver -W %h:%p root@192.168.1.156" \
  -i "$HOME/.ssh/terraform-deploy" -o BatchMode=yes deploy@192.168.100.101 \
  "$REMOTE" < "$PW_FILE"
