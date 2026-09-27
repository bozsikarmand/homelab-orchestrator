#!/bin/bash
# backup-restore-drill — prove the backups are RESTORABLE, not just present.
# The destroy gate trusts snapshot existence; a corrupt or undecryptable
# archive would only surface at the worst moment. This restores the newest
# snapshot of each repository into a 0700 temp dir, sanity-checks the
# content, and cleans up. Run monthly (systemd timer) or before big changes.
#
# Usage: scripts/backup-restore-drill.sh
set -euo pipefail

STATE_REPO="${STATE_REPO:-$HOME/.local/state/homelab/state-backup.repo}"
SECRETS_DIR="${SECRETS_DIR:-/tmp/opencode}"
PASS=0
FAIL=0
ok() { echo "PASS  $1"; PASS=$((PASS + 1)); }
bad() { echo "FAIL  $1"; FAIL=$((FAIL + 1)); }

echo "== backup restore drill =="

drill() {
  local name="$1" repo="$2" pw="$3"
  local tmp
  tmp=$(mktemp -d)
  chmod 700 "$tmp"
  trap 'rm -rf "$tmp"' RETURN

  local snap
  snap=$(RESTIC_PASSWORD="$pw" restic -r "$repo" snapshots --json 2>/dev/null \
    | jq -r 'max_by(.time) | .id // empty')
  if [[ -z "$snap" ]]; then
    bad "$name: no snapshot found"
    return
  fi

  if ! RESTIC_PASSWORD="$pw" restic -r "$repo" restore "$snap" --target "$tmp" >/dev/null 2>&1; then
    bad "$name: restore of $snap failed"
    return
  fi

  # Restic restore verifies content hashes itself — a successful restore IS
  # the integrity proof. Per-snapshot trees can legitimately be partial (the
  # 60s cadence snapshots whatever exists at that tick), so we assert
  # restorability + a content spot-check, not a file count.
  local files
  files=$(find "$tmp" -type f | wc -l)
  if [[ "$files" -lt 1 ]]; then
    bad "$name: restore of $snap produced no files"
    return
  fi
  ok "$name: snapshot $snap restored ($files files, integrity verified by restic)"

  if [[ "$name" == "gitlab-ce" ]]; then
    # The gitlab repo holds gitlab backups (config + tar) — spot-check that
    # the restored tree actually looks like one.
    if find "$tmp" \( -name 'gitlab.rb' -o -name '*.tar' \) | grep -q .; then
      ok "gitlab-ce: content spot-check (backup artifacts present)"
    else
      bad "gitlab-ce: restored tree has no gitlab.rb or backup tar"
    fi
  fi
}

# 1. workstation state-backup repo (local, always available)
if [[ -f "$STATE_REPO/config" && -s "$SECRETS_DIR/state-backup-password" ]]; then
  drill "state-backup" "$STATE_REPO" "$(cat "$SECRETS_DIR/state-backup-password")"
else
  echo "SKIP  state-backup repo (not initialised on this machine)"
fi

# 2. gitlab-ce offsite repo (R2) — needs the granular secrets
if [[ -s "$SECRETS_DIR/gitlab-ce-restic-password" && -s "$SECRETS_DIR/r2-access-key-id" ]]; then
  export AWS_ACCESS_KEY_ID=$(tr -d '[:space:]' < "$SECRETS_DIR/r2-access-key-id")
  export AWS_SECRET_ACCESS_KEY=$(tr -d '[:space:]' < "$SECRETS_DIR/r2-secret-access-key")
  REPO=$(jq -r '.gitlab_ce.restic_repository // empty' "${DEPLOY_CONFIG:-$HOME/.config/homelab/deploy-config.json}")
  [[ -n "$REPO" ]] && drill "gitlab-ce" "$REPO" "$(cat "$SECRETS_DIR/gitlab-ce-restic-password")" \
    || echo "SKIP  gitlab-ce repo (no restic_repository in the deploy config)"
else
  echo "SKIP  gitlab-ce repo (R2/restic secrets not on this machine)"
fi

echo "== drill: $PASS passed, $FAIL failed =="
[[ "$FAIL" -eq 0 ]]
