#!/usr/bin/env bash
set -euo pipefail

# Prepare secret files for the homelab deploy script.
# This script only writes the files; it does not deploy anything.

SECRETS_DIR="/tmp/opencode"
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

echo "=== Homelab secret preparation ==="
echo ""

read -rp "Proxmox API Token ID [deploy@pve!TerraformDeploy]: " token_id
if [[ -z "$token_id" ]]; then
  token_id="deploy@pve!TerraformDeploy"
fi

read -rsp "Proxmox API Token Secret: " token_secret
echo
if [[ -z "$token_secret" ]]; then
  echo "ERROR: Proxmox token secret cannot be empty" >&2
  exit 1
fi

read -rsp "Cloudflare Tunnel Token: " cf_token
echo
if [[ -z "$cf_token" ]]; then
  echo "ERROR: Cloudflare tunnel token cannot be empty" >&2
  exit 1
fi

printf '%s' "$token_id" > "$SECRETS_DIR/proxmox_token_id.txt"
printf '%s' "$token_secret" > "$SECRETS_DIR/proxmox_token_secret.txt"
printf '%s' "$cf_token" > "$SECRETS_DIR/cf_tunnel_token.txt"

chmod 600 "$SECRETS_DIR"/proxmox_token_id.txt "$SECRETS_DIR"/proxmox_token_secret.txt "$SECRETS_DIR"/cf_tunnel_token.txt

echo ""
echo "Secrets written to:"
echo "  $SECRETS_DIR/proxmox_token_id.txt"
echo "  $SECRETS_DIR/proxmox_token_secret.txt"
echo "  $SECRETS_DIR/cf_tunnel_token.txt"
echo ""
echo "You can now continue with the deploy."
