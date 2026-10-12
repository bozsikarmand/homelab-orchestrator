#!/bin/bash
# check-deploy-chain — structural guards for the deploy chain that CI can run
# without any infrastructure. This is the net under the 2026-10-12 bring-up:
# every bug that cost hours that day is a class this script now pins down.
#
#   1. deploy-from-bootstrap.sh parses
#   2. every phase_*() function is scheduled exactly once (PHASE_DAG or the
#      direct phase_openbao call) — a forgotten or duplicated phase means the
#      DAG and the functions drifted apart
#   3. every PHASE_DAG entry and dependency resolves to a defined phase
#   4. VM memory floor: workspaces pin memory_mb >= 2048 (1024 MB VMs were
#      OOM-killed by cloud-init's dnf at first boot, 2026-10-12)
#   5. end-to-end DRY_RUN: the whole chain executes with every remote op
#      (terraform/ssh/rsync/scp/vault) stubbed — exercises the phase DAG, the
#      fresh-cycle fallback paths and the ordering in seconds
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
FAIL=0
report() {
  echo "CHAIN-CHECK $1: $2"
  [[ "$1" == "FAIL" ]] && FAIL=$((FAIL + 1))
  return 0
}

CHAIN=scripts/deploy-from-bootstrap.sh

# --- 1. syntax --------------------------------------------------------------
if bash -n "$CHAIN" 2>/dev/null; then
  report OK "syntax: $CHAIN parses"
else
  report FAIL "syntax error in $CHAIN"
  echo "CHAIN-CHECK SUMMARY: $FAIL failure(s)"
  exit 1
fi

# --- 2/3. DAG consistency ----------------------------------------------------
defined=$(grep -oE '^phase_[a-z0-9_]+\(\)' "$CHAIN" | tr -d '()' | sort -u)
dag_entries=$(sed -n '/^PHASE_DAG=(/,/^)/p' "$CHAIN" | grep -oE '"[a-z0-9_]+:[^"]*"' | tr -d '"' || true)
dag_names=$(printf '%s\n' "$dag_entries" | cut -d: -f1 | sort -u)

# every defined phase is scheduled exactly once (openbao is called directly)
while IFS= read -r ph; do
  [[ -z "$ph" ]] && continue
  if [[ "$ph" == "openbao" ]]; then
    grep -q '^phase_openbao || exit 1' "$CHAIN" \
      && report OK "$ph scheduled (direct call)" \
      || report FAIL "$ph defined but never called"
    continue
  fi
  count=$(printf '%s\n' "$dag_entries" | grep -c "^${ph}:" || true)
  if [[ "$count" -eq 1 ]]; then
    report OK "$ph scheduled once"
  elif [[ "$count" -eq 0 ]]; then
    report FAIL "$ph defined but missing from PHASE_DAG (would never run)"
  else
    report FAIL "$ph scheduled ${count}x in PHASE_DAG"
  fi
done <<< "$(printf '%s\n' "$defined" | sed 's/^phase_//')"

# every DAG entry + dependency resolves to a defined phase
while IFS= read -r entry; do
  [[ -z "$entry" ]] && continue
  name="${entry%%:*}"
  deps="${entry#*:}"
  if ! grep -q "^phase_${name}()" "$CHAIN"; then
    report FAIL "PHASE_DAG entry '${name}' has no matching phase function"
    continue
  fi
  for d in $deps; do
    grep -q "^phase_${d}()" "$CHAIN" \
      || report FAIL "PHASE_DAG entry '${name}' depends on unknown phase '${d}'"
  done
done <<< "$dag_entries"

# --- 4. workspace memory floor ------------------------------------------------
mem_fail=0
for f in infrastructure/terraform/workspaces/*/main.tf; do
  mem=$(grep -oE 'memory_mb *= *[0-9]+' "$f" | grep -oE '[0-9]+$' | head -1)
  if [[ -n "$mem" && "$mem" -lt 2048 ]]; then
    report FAIL "$f pins memory_mb=$mem (< 2048 — cloud-init OOM precedent)"
    mem_fail=1
  fi
done
[[ "$mem_fail" -eq 0 ]] && report OK "workspace memory floor (>= 2048 MB)"

# --- 5. end-to-end dry run ----------------------------------------------------
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
cat > "$WORK/dry-config.json" <<'JSON'
{
  "proxmox": { "token_secret": "chain-check-dry-run-dummy" },
  "gitlab": { "runner_url": "https://gitlab.com" }
}
JSON
if DEPLOY_PHASE_LOG_DIR="$WORK/phase-logs" DRY_RUN=true \
   bash "$CHAIN" --config "$WORK/dry-config.json" > "$WORK/dry-run.log" 2>&1; then
  report OK "DRY_RUN completed end-to-end ($(grep -c 'dry-run' "$WORK/dry-run.log") stubbed calls)"
else
  report FAIL "DRY_RUN exited non-zero — last lines:"
  tail -15 "$WORK/dry-run.log" | sed 's/^/    /'
fi

echo "CHAIN-CHECK SUMMARY: $FAIL failure(s)"
exit "$FAIL"
