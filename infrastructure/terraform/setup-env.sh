#!/usr/bin/env bash
set -euo pipefail

# Fill Proxmox (and optionally Cloudflare) secrets into all Terraform workspace .env files.
# The secret is read from the terminal and never printed.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DEFAULT_TOKEN_ID="deploy@pve!TerraformDeploy"

read -rp "Proxmox API Token ID [${DEFAULT_TOKEN_ID}]: " token_id
if [ -z "${token_id}" ]; then
  token_id="${DEFAULT_TOKEN_ID}"
fi

read -rsp "Proxmox API Token Secret: " token_secret
echo

if [ -z "${token_secret}" ]; then
  echo "ERROR: token secret cannot be empty" >&2
  exit 1
fi

read -rp "Cloudflare Tunnel Token (leave empty to skip): " cf_token

# Find all .env files under this directory
mapfile -t env_files < <(find "${SCRIPT_DIR}" -type f -name '.env' -o -name '.env.bootstrap')

for f in "${env_files[@]}"; do
  sed -i "s|^export PM_API_TOKEN_ID=.*|export PM_API_TOKEN_ID=\"${token_id}\"|" "$f"
  sed -i "s|^export PM_API_TOKEN_SECRET=.*|export PM_API_TOKEN_SECRET=\"${token_secret}\"|" "$f"
  sed -i "s|^export TF_VAR_proxmox_api_token_id=.*|export TF_VAR_proxmox_api_token_id=\"\${PM_API_TOKEN_ID}\"|" "$f"
  sed -i "s|^export TF_VAR_proxmox_api_token_secret=.*|export TF_VAR_proxmox_api_token_secret=\"\${PM_API_TOKEN_SECRET}\"|" "$f"

  if [ -n "${cf_token}" ]; then
    sed -i "s|^export TF_VAR_cloudflare_tunnel_token=.*|export TF_VAR_cloudflare_tunnel_token=\"${cf_token}\"|" "$f"
  fi

done

echo "Updated ${#env_files[@]} .env file(s)."
