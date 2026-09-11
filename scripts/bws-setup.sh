#!/usr/bin/env bash
#
# One-time Bitwarden Secrets Manager onboarding for this machine.
# Prompts for the machine-account credentials and writes ~/.config/homelab/bws.env
# (mode 600), which bws-secrets.sh and deploy-homelab.sh source automatically.
#
set -euo pipefail

ENV_FILE="${BWS_ENV_FILE:-$HOME/.config/homelab/bws.env}"

if [[ -s "$ENV_FILE" ]]; then
  echo "bws.env already exists: $ENV_FILE"
  read -r -p "Overwrite it? [y/N] " ans
  [[ "$ans" == "y" || "$ans" == "Y" ]] || { echo "Aborted."; exit 0; }
fi

mkdir -p "$(dirname "$ENV_FILE")"

read -r -p "BWS access token (0.... from the machine account): " tok
read -r -p "Organization ID (UUID): " org
read -r -p "API host [https://api.bitwarden.com]: " api
read -r -p "Project ID (only needed for push, Enter to skip): " proj

api="${api:-https://api.bitwarden.com}"

{
  printf 'BWS_ACCESS_TOKEN=%q\n' "$tok"
  printf 'BWS_ORGANIZATION_ID=%q\n' "$org"
  printf 'BWS_API_URL=%q\n' "$api"
  [[ -n "$proj" ]] && printf 'BWS_PROJECT_ID=%q\n' "$proj"
} > "$ENV_FILE"
chmod 600 "$ENV_FILE"
echo "Done: $ENV_FILE (600)"
echo "Next: scripts/bws-secrets.sh push   # upload the secrets"
