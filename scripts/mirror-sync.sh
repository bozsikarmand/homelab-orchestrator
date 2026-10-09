#!/bin/bash
#
# One-way mirror sync: local GitLab (source of truth) -> GitHub mirrors.
#
# Maintains bare mirror clones under MIRROR_ROOT, refreshes them from the
# local GitLab, and pushes --mirror to the matching GitHub repos via SSH
# deploy keys (write) configured on the GitHub side. GitHub is read-only
# from this point on: any direct push there is overwritten by the next sync.
#
# Runs from cron on an always-on VM (e.g. the gitlab-runner VM). Requires:
#   - SSH access to the local GitLab (VPN-internal, port 2222)
#   - a GitHub SSH key with a write deploy key on EACH target repo
#   - REPOS_FILE with "<local-namespace/repo> <github-org/repo>" rows
#
set -uo pipefail

MIRROR_ROOT="${MIRROR_ROOT:-/var/lib/repo-mirrors}"
REPOS_FILE="${REPOS_FILE:-/etc/homelab/mirror-repos.conf}"
LOCK_DIR="${LOCK_DIR:-/var/lib/repo-mirrors/.locks}"
LOG_PREFIX="$(date '+%F %T')"

mkdir -p "$MIRROR_ROOT" "$LOCK_DIR"

ok=0
failed=0

sync_one() {
  local src="$1" dst="$2" name dir
  name="${src##*/}"
  dir="$MIRROR_ROOT/${name}.git"

  (
    # one sync per repo at a time; a stale previous run must not overlap
    if ! flock -n 9; then
      echo "$LOG_PREFIX [SKIP] $name: another sync holds the lock"
      exit 0
    fi

    if [[ ! -d "$dir" ]]; then
      if ! git clone --mirror "$src" "$dir" >/dev/null 2>&1; then
        echo "$LOG_PREFIX [FAIL] $name: initial mirror clone from $src"
        exit 1
      fi
    fi

    if ! git -C "$dir" remote update --prune >/dev/null 2>&1; then
      echo "$LOG_PREFIX [FAIL] $name: refresh from local GitLab"
      exit 1
    fi

    if ! git -C "$dir" push --mirror "git@github-mirror:${dst}.git" >/dev/null 2>&1; then
      echo "$LOG_PREFIX [FAIL] $name: push to GitHub ($dst) — check the deploy key and branch protection"
      exit 1
    fi

    echo "$LOG_PREFIX [OK]   $name -> $dst"
    exit 0
  ) 9>"$LOCK_DIR/${name}.lock"
}

if [[ ! -f "$REPOS_FILE" ]]; then
  echo "$LOG_PREFIX [ERROR] repos file not found: $REPOS_FILE" >&2
  exit 2
fi

while read -r src dst; do
  [[ -z "${src:-}" || "${src:0:1}" == "#" ]] && continue
  if sync_one "$src" "$dst"; then
    ok=$((ok + 1))
  else
    failed=$((failed + 1))
  fi
done < "$REPOS_FILE"

echo "$LOG_PREFIX mirror sync done: $ok ok, $failed failed"
[[ "$failed" -eq 0 ]]
