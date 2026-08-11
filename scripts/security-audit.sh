#!/bin/sh
set -u

echo "============================================"
echo "  Homelab Orchestrator Security Audit"
echo "============================================"
echo ""

ERRORS=0
WARNINGS=0

error() { echo "  [FAIL] $1"; ERRORS=$((ERRORS + 1)); }
warn()  { echo "  [WARN] $1"; WARNINGS=$((WARNINGS + 1)); }
pass()  { echo "  [PASS] $1"; }

# Helper: grep TypeScript source files (excludes node_modules, dist, generated)
grep_ts() {
  find apps/api/src apps/web/src \( -name '*.ts' -o -name '*.tsx' \) \
    2>/dev/null \
    | grep -v node_modules | grep -v '/dist/' | grep -v '/generated/' \
    | xargs -r grep -n -E "$@" 2>/dev/null
}

# Helper: grep only API source
grep_api() {
  find apps/api/src \( -name '*.ts' -o -name '*.tsx' \) \
    2>/dev/null \
    | grep -v node_modules | grep -v '/dist/' | grep -v '/generated/' \
    | xargs -r grep -n -E "$@" 2>/dev/null
}

# --- 1. Dependency audit ---
echo "=== Dependency Audit ==="
if pnpm audit --audit-level=high 2>/dev/null; then
  pass "No high/critical vulnerabilities"
else
  warn "Dependency vulnerabilities found (run: pnpm audit)"
fi
echo ""

# --- 2. Hardcoded secrets ---
echo "=== Hardcoded Secrets Check ==="
SECRETS_FOUND=$(find apps/api/src apps/web/src packages/services \
  \( -name '*.ts' -o -name '*.tsx' -o -name '*.yaml' \) \
  2>/dev/null \
  | grep -v node_modules | grep -v '/dist/' | grep -v '/generated/' \
  | xargs -r grep -n -E "password\s*=\s*[\"'][^\"']{8,}|secret\s*=\s*[\"'][^\"']{8,}|token\s*=\s*[\"'][^\"']{8,}" 2>/dev/null \
  | grep -v -E 'test|spec|example|placeholder|TODO|generate|process\.env|\.env' \
  || true)

if [ -z "$SECRETS_FOUND" ]; then
  pass "No hardcoded secrets detected"
else
  warn "Potential hardcoded secrets found:"
  echo "$SECRETS_FOUND" | head -10
fi
echo ""

# --- 3. eval/exec patterns ---
echo "=== Dangerous Code Patterns ==="
EVAL_FOUND=$(grep_ts '\beval\(|new Function\(' || true)

if [ -z "$EVAL_FOUND" ]; then
  pass "No eval() or new Function() usage"
else
  error "eval/Function patterns found:"
  echo "$EVAL_FOUND"
fi

# Check for SQL injection (raw queries)
RAW_SQL=$(grep_api '\$queryRaw|\$executeRaw|\.query\(' || true)

if [ -z "$RAW_SQL" ]; then
  pass "No raw SQL queries"
else
  warn "Raw SQL queries found (verify parameterized):"
  echo "$RAW_SQL" | head -5
fi

# Check for command injection
CMD_INJECTION=$(grep_api 'execFile|exec\(' | grep -v -E 'execFileAsync|promisify|import' || true)

if [ -z "$CMD_INJECTION" ]; then
  pass "No direct exec() calls (using execFile is safer)"
else
  warn "exec() calls found (prefer execFile):"
  echo "$CMD_INJECTION" | head -5
fi
echo ""

# --- 4. Security headers ---
echo "=== Security Headers ==="
HEADERS_FOUND=$(grep_api 'X-Content-Type-Options|X-Frame-Options|Strict-Transport-Security|Referrer-Policy' || true)

if [ -n "$HEADERS_FOUND" ]; then
  pass "Security headers configured"
else
  error "Security headers not found in API code"
fi
echo ""

# --- 5. Authentication checks ---
echo "=== Authentication ==="
JWT_VERIFY=$(find apps/api/src/middleware -name '*.ts' 2>/dev/null \
  | xargs -r grep -n -E 'verifyBootstrapToken|verifyKeycloakToken|authenticate' 2>/dev/null || true)

if [ -n "$JWT_VERIFY" ]; then
  pass "JWT verification in auth middleware"
else
  error "No JWT verification found in middleware"
fi

RATE_LIMIT=$(grep_api 'rateLimit|rateLimiter' || true)

if [ -n "$RATE_LIMIT" ]; then
  pass "Rate limiting configured"
else
  warn "No rate limiting found"
fi
echo ""

# --- 6. Encryption ---
echo "=== Encryption ==="
ENCRYPTION=$(grep_api 'encryptAsync|decryptAsync|transit|aes-256' || true)

if [ -n "$ENCRYPTION" ]; then
  pass "Encryption in use (Transit + AES fallback)"
else
  error "No encryption found"
fi
echo ""

# --- 7. Shell script safety ---
echo "=== Shell Script Safety ==="
UNSAFE_SHELL=$(find packages/services/ infrastructure/ -name "*.sh" -exec grep -Hn 'eval ' {} + 2>/dev/null || true)

if [ -z "$UNSAFE_SHELL" ]; then
  pass "No unsafe eval in shell scripts"
else
  warn "eval usage in shell scripts:"
  echo "$UNSAFE_SHELL" | head -5
fi
echo ""

# --- 8. Pre-commit secret scan ---
echo "=== Pre-commit Secret Scan ==="
if [ -x "./scripts/scan-secrets.sh" ]; then
  if ./scripts/scan-secrets.sh >/dev/null 2>&1; then
    pass "Secret scan clean"
  else
    warn "Secret scan found issues (run ./scripts/scan-secrets.sh)"
  fi
else
  warn "scan-secrets.sh not found or not executable"
fi
echo ""

# --- Summary ---
echo "============================================"
echo "  Results: $ERRORS errors, $WARNINGS warnings"
echo "============================================"

if [ "$ERRORS" -gt 0 ]; then
  exit 1
fi
