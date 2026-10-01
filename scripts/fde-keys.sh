#!/usr/bin/env bash
#
# fde-keys — manage per-VM FDE recovery passphrases (break-glass).
#
# Canonical runtime store: OpenBao orchestrator/infra/fde/<vm> (written by
# provisioner-fde's store step at deploy time). BWS is the operator-facing,
# cloud-resident break-glass copy — this script syncs between a local
# directory and BWS, and can pull a single key from OpenBao into both.
#
# Usage:
#   scripts/fde-keys.sh list                     # BWS keys homelab-fde-* (vm names only)
#   scripts/fde-keys.sh fetch [vm ...]           # BWS -> ~/.config/homelab/fde-keys/<vm>.key
#   scripts/fde-keys.sh push [vm ...]            # local dir -> BWS (create or update)
#   scripts/fde-keys.sh pull-openbao <vm>        # OpenBao -> local dir (+ push to BWS)
#
# Configuration: same as bws-secrets.sh (BWS_ACCESS_TOKEN / BWS_PROJECT_ID,
# auto-sourced from ~/.config/homelab/bws.env).
set -euo pipefail

BWS_ENV_FILE="${BWS_ENV_FILE:-$HOME/.config/homelab/bws.env}"
if [[ -s "$BWS_ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  . "$BWS_ENV_FILE"
fi

CMD="${1:?usage: fde-keys.sh list|fetch|push|pull-openbao <vm>}"
BWS_ACCESS_TOKEN="${BWS_ACCESS_TOKEN:?BWS_ACCESS_TOKEN is required (scripts/bws-setup.sh writes bws.env)}"
BWS_PROJECT_ID="${BWS_PROJECT_ID:?BWS_PROJECT_ID is required (scripts/bws-setup.sh writes bws.env)}"
SECRETS_DIR="${SECRETS_DIR:-/tmp/opencode}"
FDE_KEYS_DIR="${FDE_KEYS_DIR:-$HOME/.config/homelab/fde-keys}"
BWS_VERSION="${BWS_VERSION:-2.1.0}"
KEY_PREFIX="homelab-fde-"

log()  { echo "[fde-keys] $*"; }
fail() { echo "[fde-keys][ERROR] $*" >&2; exit 1; }

[[ "$CMD" =~ ^[a-z-]+$ ]] || fail "invalid command"

# ---------------------------------------------------------------------------
# bws CLI resolution (same pinned pattern as bws-secrets.sh)
# ---------------------------------------------------------------------------
BWS_BIN="${BWS_BIN:-}"
if [[ -z "$BWS_BIN" ]]; then
  BWS_DIR="$SECRETS_DIR/bws-bin"
  BWS_BIN="$BWS_DIR/bws"
  if [[ ! -x "$BWS_BIN" ]]; then
    mkdir -p "$BWS_DIR"
    log "downloading bws CLI v$BWS_VERSION..."
    curl -fsSL -o "$BWS_DIR/bws.zip" \
      "https://github.com/bitwarden/sdk-sm/releases/download/bws-v$BWS_VERSION/bws-x86_64-unknown-linux-gnu-$BWS_VERSION.zip" \
      || fail "could not download the bws CLI (set BWS_BIN to a local binary)"
    (cd "$BWS_DIR" && unzip -o -q bws.zip && rm -f bws.zip)
    [[ -f "$BWS_BIN" ]] || fail "bws archive did not contain the binary"
    chmod +x "$BWS_BIN"
  fi
fi

bws() { BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" "$@"; }

valid_vm() { [[ "$1" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]]; }

secret_id_by_key() {
  bws secret list "$BWS_PROJECT_ID" | python3 -c "
import sys, json
key = sys.argv[1]
try:
    for s in json.load(sys.stdin):
        if s.get('key') == key:
            print(s['id'])
except Exception:
    pass
" "$1"
}

case "$CMD" in
  list)
    bws secret list "$BWS_PROJECT_ID" | python3 -c "
import sys, json
for s in json.load(sys.stdin):
    k = s.get('key', '')
    if k.startswith('$KEY_PREFIX'):
        print(k[len('$KEY_PREFIX'):])
"
    ;;

  fetch)
    mkdir -p "$FDE_KEYS_DIR"; chmod 700 "$FDE_KEYS_DIR"
    shift
    if [[ $# -gt 0 ]]; then
      VMS=("$@")
    else
      mapfile -t VMS < <(BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" "$BWS_BIN" secret list "$BWS_PROJECT_ID" | python3 -c "
import sys, json
for s in json.load(sys.stdin):
    k = s.get('key', '')
    if k.startswith('$KEY_PREFIX'):
        print(k[len('$KEY_PREFIX'):])
")
    fi
    [[ ${#VMS[@]} -gt 0 ]] || { log "no fde keys in BWS"; exit 0; }
    for vm in "${VMS[@]}"; do
      valid_vm "$vm" || fail "invalid vm name: $vm"
      id="$(secret_id_by_key "$KEY_PREFIX$vm")"
      [[ -n "$id" ]] || { log "skip $vm (not in BWS)"; continue; }
      bws secret get "$id" | python3 -c "
import sys, json
print(json.load(sys.stdin)['value'], end='')
" > "$FDE_KEYS_DIR/$vm.key"
      chmod 600 "$FDE_KEYS_DIR/$vm.key"
      log "fetched $vm ($FDE_KEYS_DIR/$vm.key)"
    done
    ;;

  push)
    mkdir -p "$FDE_KEYS_DIR"
    shift
    if [[ $# -gt 0 ]]; then
      VMS=("$@")
    else
      mapfile -t VMS < <(ls "$FDE_KEYS_DIR"/*.key 2>/dev/null | xargs -n1 basename 2>/dev/null | sed 's/\.key$//')
    fi
    [[ ${#VMS[@]} -gt 0 ]] || { log "no local keys in $FDE_KEYS_DIR"; exit 0; }
    for vm in "${VMS[@]}"; do
      valid_vm "$vm" || fail "invalid vm name: $vm"
      path="$FDE_KEYS_DIR/$vm.key"
      [[ -f "$path" ]] || { log "skip $vm ($path missing)"; continue; }
      value="$(cat "$path"; printf x)"; value="${value%x}"
      id="$(secret_id_by_key "$KEY_PREFIX$vm")"
      if [[ -n "$id" ]]; then
        bws secret edit "$id" --value="$value" >/dev/null || fail "failed to update $vm"
        log "updated $vm"
      else
        bws secret create -- "$KEY_PREFIX$vm" "$value" "$BWS_PROJECT_ID" >/dev/null || fail "failed to create $vm"
        log "created $vm"
      fi
    done
    ;;

  pull-openbao)
    vm="${2:?usage: fde-keys.sh pull-openbao <vm>}"
    valid_vm "$vm" || fail "invalid vm name: $vm"
    SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    value="$("$SCRIPT_DIR/vault-read.sh" "fde/$vm" infra)" \
      || fail "could not read orchestrator/infra/fde/$vm from OpenBao"
    [[ -n "$value" ]] || fail "empty value at orchestrator/infra/fde/$vm"
    mkdir -p "$FDE_KEYS_DIR"; chmod 700 "$FDE_KEYS_DIR"
    printf '%s' "$value" > "$FDE_KEYS_DIR/$vm.key"
    chmod 600 "$FDE_KEYS_DIR/$vm.key"
    unset value
    log "pulled $vm from OpenBao ($FDE_KEYS_DIR/$vm.key); pushing to BWS"
    BWS_ACCESS_TOKEN="$BWS_ACCESS_TOKEN" BWS_PROJECT_ID="$BWS_PROJECT_ID" \
      BWS_BIN="$BWS_BIN" FDE_KEYS_DIR="$FDE_KEYS_DIR" "$0" push "$vm"
    ;;

  *)
    fail "unknown command: $CMD"
    ;;
esac
