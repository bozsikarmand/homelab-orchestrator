#!/bin/sh
# Pre-commit / CI secret scanner
# Scans staged or tracked files for potential secret leaks.
# Exit code 0 = clean, non-zero = potential leak detected.

set -u

ERRORS=0

error() { echo "  [FAIL] $1"; ERRORS=$((ERRORS + 1)); }
pass() { echo "  [PASS] $1"; }

# Files to scan (exclude lockfiles, samples, tests, env examples)
scan_files() {
  git diff --cached --name-only --diff-filter=ACM 2>/dev/null \
    | grep -vE '^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|\.env\.example|.*\.test\.ts|.*\.spec\.ts|.*\.sample)$' \
    | grep -vE '^(apps/api/src/generated/|dist/|node_modules/|coverage/|\.turbo/)'
}

# Check for .env files accidentally staged
echo "=== Checking for environment files in git ==="
ENV_FILES=$(git diff --cached --name-only --diff-filter=ACM 2>/dev/null | grep -E '^\.env' || true)
if [ -n "$ENV_FILES" ]; then
  error "Environment files staged for commit:"
  echo "$ENV_FILES"
else
  pass "No environment files staged"
fi
echo ""

# Check for secrets in staged files
echo "=== Scanning staged files for potential secrets ==="
FILES=$(scan_files)
if [ -z "$FILES" ]; then
  pass "No files to scan"
else
  FOUND=$(echo "$FILES" | xargs -r grep -n -E "(password|passwd|pwd|secret|token|api_key|apikey|access_key|private_key)[:=][[:space:]]*[\"']?[A-Za-z0-9_\-]{16,}[\"']?|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|eyJ[A-Za-z0-9_\-]*\.eyJ[A-Za-z0-9_\-]*\.[A-Za-z0-9_\-]*" 2>/dev/null \
    | grep -vE 'example|placeholder|TODO|process\.env|getConfig|generate|random|dummy' \
    || true)
  if [ -n "$FOUND" ]; then
    error "Potential secrets found in staged files:"
    echo "$FOUND" | head -20
  else
    pass "No obvious secrets in staged files"
  fi
fi
echo ""

# Check for PVE API tokens specifically
echo "=== Checking for Proxmox API tokens ==="
PVE_FOUND=$(echo "$FILES" | grep -v '^scripts/scan-secrets.sh$' | xargs -r grep -n -E "PVEAPIToken=[A-Za-z0-9!@#$%^&*+=]{8,}|PVE:[a-zA-Z0-9@._!]+:[0-9a-f]+::" 2>/dev/null || true)
if [ -n "$PVE_FOUND" ]; then
  error "Proxmox API token pattern found:"
  echo "$PVE_FOUND" | head -10
else
  pass "No Proxmox API tokens in staged files"
fi
echo ""

echo "============================================"
if [ "$ERRORS" -gt 0 ]; then
  echo "  Secret scan FAILED: $ERRORS issue(s) found"
  echo "  If these are false positives, use --no-verify or adjust the scan"
  exit 1
fi

echo "  Secret scan PASSED"
exit 0
