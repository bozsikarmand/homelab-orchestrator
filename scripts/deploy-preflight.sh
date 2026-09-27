#!/bin/bash
# deploy-preflight — cheap, read-only checks BEFORE a ~2h deploy.
# Every hard failure this week (kcadm +, readiness-401, temp-key regen,
# missing gitlab CNAME, CDN timeouts) was only discovered mid-deploy; the
# expensive fix is discovering them afterwards. Non-zero exit on any FAIL.
#
# Usage: scripts/deploy-preflight.sh [deploy-config.json]
set -uo pipefail

CONFIG="${1:-$HOME/.config/homelab/deploy-config.json}"
PASS=0
FAIL=0
ok() { echo "PASS  $1"; PASS=$((PASS + 1)); }
bad() { echo "FAIL  $1"; FAIL=$((FAIL + 1)); }
warn() { echo "WARN  $1"; }
skip() { echo "SKIP  $1"; }

echo "== deploy preflight =="

# --- 1. config parses, required keys present --------------------------------
if [[ ! -s "$CONFIG" ]]; then
  bad "deploy config not found: $CONFIG"
  echo "preflight: $FAIL failure(s)"; exit 1
fi
if ! jq empty "$CONFIG" 2>/dev/null; then
  bad "deploy config is not valid JSON"
  echo "preflight: $FAIL failure(s)"; exit 1
fi
ok "config parses: $CONFIG"

for key in domain pm_api_url pm_api_token_id pm_api_token_secret cf_api_token; do
  val=$(jq -r --arg k "$key" '.[$k] // empty' "$CONFIG")
  if [[ -n "$val" ]]; then ok "config key present: $key"; else bad "config key missing/empty: $key"; fi
done

# --- 2. ssh keys -------------------------------------------------------------
for k in terraform-deploy homeserver; do
  f="$HOME/.ssh/$k"
  if [[ -s "$f" ]]; then
    perms=$(stat -c '%a' "$f")
    [[ "$perms" == "600" ]] && ok "ssh key $k (600)" || warn "ssh key $k perms=$perms (want 600)"
  else
    bad "ssh key missing: $f"
  fi
done

TOK=$(jq -r '.cf_api_token // empty' "$CONFIG")
DOMAIN=$(jq -r '.domain // empty' "$CONFIG")

# --- 3. CF token works (zone read) -------------------------------------------
if [[ -n "$TOK" ]]; then
  if curl -fsS -H "Authorization: Bearer $TOK" \
      "https://api.cloudflare.com/client/v4/zones?name=$DOMAIN" 2>/dev/null \
      | jq -e '.success' >/dev/null; then
    ok "CF API token: zone read ($DOMAIN)"
    ZONE_ID=$(curl -fsS -H "Authorization: Bearer $TOK" \
      "https://api.cloudflare.com/client/v4/zones?name=$DOMAIN" 2>/dev/null | jq -r '.result[0].id')
    ACC_ID=$(curl -fsS -H "Authorization: Bearer $TOK" \
      "https://api.cloudflare.com/client/v4/zones/$ZONE_ID" 2>/dev/null | jq -r '.result.account.id')
  else
    bad "CF API token rejected (zone read) — renew it in the dashboard"
    ZONE_ID=""; ACC_ID=""
  fi
else
  skip "CF token empty — zone/DNS checks skipped"; ZONE_ID=""; ACC_ID=""
fi

# --- 4. tunnel: every ingress hostname has a DNS record pointing at it -------
# This is the exact class of the 2026-09-27 gitlab Error 1033.
if [[ -n "$TOK" && -n "$ACC_ID" && -n "$ZONE_ID" ]]; then
  TUNNELS=$(curl -fsS -H "Authorization: Bearer $TOK" \
    "https://api.cloudflare.com/client/v4/accounts/$ACC_ID/cfd_tunnel?is_deleted=false" 2>/dev/null)
  TUNNEL_ID=$(echo "$TUNNELS" | jq -r '.result[] | select(.name=="homelab") | .id' | head -1)
  if [[ -n "$TUNNEL_ID" ]]; then
    ok "tunnel 'homelab' exists ($TUNNEL_ID)"
    INGRESS=$(curl -fsS -H "Authorization: Bearer $TOK" \
      "https://api.cloudflare.com/client/v4/accounts/$ACC_ID/cfd_tunnel/$TUNNEL_ID/configurations" 2>/dev/null \
      | jq -r '.result.config.ingress[] | select(.hostname) | .hostname')
    [[ -z "$INGRESS" ]] && warn "tunnel has no hostname ingress entries"
    for host in $INGRESS; do
      rec=$(curl -fsS -H "Authorization: Bearer $TOK" \
        "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/dns_records?name=$host" 2>/dev/null \
        | jq -r '.result[0] | (.content // "MISSING")')
      if [[ "$rec" == "${TUNNEL_ID}.cfargotunnel.com" ]]; then
        ok "DNS<->ingress: $host"
      elif [[ "$rec" == "MISSING" ]]; then
        bad "DNS record MISSING for ingress host: $host (Error 1033 class)"
      else
        bad "DNS for $host points elsewhere: $rec"
      fi
    done
  else
    bad "tunnel 'homelab' not found"
  fi
fi

# --- 5. destroy gate freshness (advisory) ------------------------------------
SECRETS_DIR="${SECRETS_DIR:-/tmp/opencode}"
if [[ -s "$SECRETS_DIR/gitlab-ce-restic-password" && -x "$(command -v restic || true)" ]]; then
  export RESTIC_PASSWORD=$(cat "$SECRETS_DIR/gitlab-ce-restic-password")
  [[ -s "$SECRETS_DIR/r2-access-key-id" ]] && export AWS_ACCESS_KEY_ID=$(tr -d '[:space:]' < "$SECRETS_DIR/r2-access-key-id")
  [[ -s "$SECRETS_DIR/r2-secret-access-key" ]] && export AWS_SECRET_ACCESS_KEY=$(tr -d '[:space:]' < "$SECRETS_DIR/r2-secret-access-key")
  REPO=$(jq -r '.gitlab_ce.restic_repository // empty' "$CONFIG")
  latest=$(RESTIC_PASSWORD="$RESTIC_PASSWORD" restic -r "$REPO" snapshots --json 2>/dev/null \
    | jq -r '[.[] | .time] | max // empty')
  if [[ -n "$latest" ]]; then
    age_h=$(( ($(date +%s) - $(date -d "$latest" +%s 2>/dev/null || echo 0)) / 3600 ))
    if (( age_h < 26 )); then ok "destroy gate: newest gitlab backup ${age_h}h old"; else warn "destroy gate: backup ${age_h}h old (>26h — plain --destroy will refuse)"; fi
  else
    warn "destroy gate: no restic snapshot readable (repo or creds issue)"
  fi
else
  skip "restic snapshot check (password/tooling not on this machine)"
fi

echo "== preflight: $PASS passed, $FAIL failed =="
[[ "$FAIL" -eq 0 ]]
