#!/usr/bin/env bash
# Offline-safe OpenTofu checks for infrastructure/terraform: fmt + validate
# with -backend=false. No state, no credentials, no Proxmox: plan/apply are
# NOT run here (they require real infrastructure).
#
# The workspaces use modules from the homelab-core repository via relative
# paths, so homelab-core must be checked out next to this repository:
#   ../homelab-core  (https://github.com/bozsikarmand/homelab-core)
#
# Usage: scripts/tofu-validate.sh        (TOFU=terraform to use Terraform)
set -euo pipefail

cd "$(dirname "$0")/.."
TOFU="${TOFU:-tofu}"
command -v "$TOFU" >/dev/null || { echo "ERROR: $TOFU not found (install OpenTofu, or set TOFU=terraform)" >&2; exit 1; }
[[ -d ../homelab-core/infrastructure/terraform/modules ]] || {
  echo "ERROR: ../homelab-core not found; clone https://github.com/bozsikarmand/homelab-core.git next to this repository" >&2
  exit 1
}

fail=0
echo "== $TOFU fmt -check"
"$TOFU" fmt -check -recursive infrastructure/terraform || fail=1

for dir in infrastructure/terraform/bootstrap infrastructure/terraform/workspaces/*/; do
  dir="${dir%/}"
  [[ -n "$(find "$dir" -maxdepth 1 -name '*.tf' -print -quit)" ]] || continue
  if "$TOFU" -chdir="$dir" init -backend=false -input=false >/dev/null 2>"/tmp/tofu-init.$$" \
    && "$TOFU" -chdir="$dir" validate -no-color >/dev/null 2>"/tmp/tofu-init.$$"; then
    echo "OK    $dir"
  else
    echo "FAIL  $dir"; sed 's/^/      /' "/tmp/tofu-init.$$"; fail=1
  fi
done
rm -f "/tmp/tofu-init.$$"
exit "$fail"
