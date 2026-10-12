#!/bin/bash
# ci-script-lint — guard the shell layer, where this week's deploy bugs lived
# (kcadm + readiness, temp-key regen, swallowed failures, unmasked secrets).
# Read-only; exits non-zero on any finding. Runs in CI and via pre-commit.
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
FAIL=0

report() {
  echo "SCRIPT-LINT $1: $2"
  [[ "$1" == "FAIL" ]] && FAIL=$((FAIL + 1))
}

# --- 1. syntax: every shell script must parse -------------------------------
# homelab-core is scanned too when checked out next to this repo (dev machine
# and the bootstrap); in CI it is not cloned, so this silently no-ops there.
while IFS= read -r f; do
  if ! bash -n "$f" 2>/dev/null; then
    report FAIL "syntax error: $f"
  fi
done < <(find scripts infrastructure/terraform ../homelab-core/infrastructure \
  -name '*.sh' -type f 2>/dev/null)

# --- 2. swallowed critical commands ------------------------------------------
# `|| true` (or `|| :`) right after a command whose failure must be loud.
# Narrow but deadly: correctness-critical commands whose silent no-op
# changes behavior. Probes/cleanups (podman stop || true, rm -f || true)
# are idiomatic and stay allowed.
while IFS= read -r match; do
  report FAIL "swallowed failure (|| true) on a correctness-critical command: $match"
done < <(grep -rnE 'store_secret[^|]*(\|\|[[:space:]]*(true|:))' \
  scripts/ infrastructure/ 2>/dev/null | grep -vF '.terraform/' | grep -v 'ci-script-lint')

# --- 3. unmasked secret output ------------------------------------------------
# Echo/printf of fetched or file-read secrets. Allowed: length/hash/prefix
# forms and assignments into variables.
# Flag secrets printed to STDOUT. Sanctioned transports are excluded:
# piping into ssh/run_on for a remote `cat > file`, variable assignments,
# and explicit length/hash masking.
while IFS= read -r match; do
  report FAIL "possible unmasked secret in output: $match"
done < <(grep -rnE '(echo|printf)[^#]*(\$\(fetch_secret|cat[^|]*(/secrets/|password|token))' \
  scripts/ 2>/dev/null \
  | grep -vE '(\| *(run_on|ssh)|cat *>|len=|sha256|#\{|-l |wc -c|LC_|:-\$\()' \
  | grep -v 'ci-script-lint')

# --- 4. floating remote-env references ---------------------------------------
# run_on/heredoc remote scripts cannot see the local environment — flag
# ${VAR} reads inside REMOTE heredocs that are not __PLACEHOLDER__-style
# (the 2026-09-27 GITLAB_USER_PUBKEY bug class).
while IFS= read -r match; do
  report FAIL "remote script reads a local-only env var: $match"
done < <(awk '
  /REMOTE_EOF/ { inremote = !inremote; next }
  inremote && /\$\{[A-Z_]+\}/ && !/__PLACEHOLDER__/ && !/\$\{[A-Z_]+:-/ {
    print FILENAME ":" FNR ":" $0
  }
' scripts/deploy-from-bootstrap.sh 2>/dev/null)

echo "script-lint: $FAIL finding(s)"
[[ "$FAIL" -eq 0 ]]
