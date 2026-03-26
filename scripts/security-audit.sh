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
SECRETS_FOUND=$(grep -rn -E \
  "password\s*=\s*[\"'][^\"']{8,}|secret\s*=\s*[\"'][^\"']{8,}|token\s*=\s*[\"'][^\"']{8,}" \
  apps/api/src/ apps/web/src/ packages/services/ \
  --include="*.ts" --include="*.tsx" --include="*.yaml" \
  --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=generated \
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
EVAL_FOUND=$(grep -rn -E '\beval\(|new Function\(' \
  apps/api/src/ apps/web/src/ \
  --include="*.ts" --include="*.tsx" \
  --exclude-dir=node_modules --exclude-dir=generated || true)

if [ -z "$EVAL_FOUND" ]; then
  pass "No eval() or new Function() usage"
else
  error "eval/Function patterns found:"
  echo "$EVAL_FOUND"
fi

# Check for SQL injection (raw queries)
RAW_SQL=$(grep -rn -E '\$queryRaw|\$executeRaw|\.query\(' \
  apps/api/src/ --include="*.ts" \
  --exclude-dir=node_modules --exclude-dir=generated || true)

if [ -z "$RAW_SQL" ]; then
  pass "No raw SQL queries"
else
  warn "Raw SQL queries found (verify parameterized):"
  echo "$RAW_SQL" | head -5
fi

# Check for command injection (template literals in exec)
CMD_INJECTION=$(grep -rn -E 'execFile|exec\(' \
  apps/api/src/ --include="*.ts" \
  --exclude-dir=node_modules --exclude-dir=generated \
  | grep -v -E 'execFileAsync|promisify|import' || true)

if [ -z "$CMD_INJECTION" ]; then
  pass "No direct exec() calls (using execFile is safer)"
else
  warn "exec() calls found (prefer execFile):"
  echo "$CMD_INJECTION" | head -5
fi
echo ""

# --- 4. Security headers ---
echo "=== Security Headers ==="
HEADERS_FOUND=$(grep -rn -E \
  'X-Content-Type-Options|X-Frame-Options|Strict-Transport-Security|Referrer-Policy' \
  apps/api/src/ --include="*.ts" --exclude-dir=generated || true)

if [ -n "$HEADERS_FOUND" ]; then
  pass "Security headers configured"
else
  error "Security headers not found in API code"
fi
echo ""

# --- 5. Authentication checks ---
echo "=== Authentication ==="
JWT_VERIFY=$(grep -rn -E 'verifyBootstrapToken|verifyKeycloakToken|authenticate' \
  apps/api/src/middleware/ --include="*.ts" || true)

if [ -n "$JWT_VERIFY" ]; then
  pass "JWT verification in auth middleware"
else
  error "No JWT verification found in middleware"
fi

RATE_LIMIT=$(grep -rn -E 'rateLimit|rateLimiter' \
  apps/api/src/ --include="*.ts" --exclude-dir=generated || true)

if [ -n "$RATE_LIMIT" ]; then
  pass "Rate limiting configured"
else
  warn "No rate limiting found"
fi
echo ""

# --- 6. Encryption ---
echo "=== Encryption ==="
ENCRYPTION=$(grep -rn -E 'encryptAsync|decryptAsync|transit|aes-256' \
  apps/api/src/ --include="*.ts" --exclude-dir=generated || true)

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

# --- Summary ---
echo "============================================"
echo "  Results: $ERRORS errors, $WARNINGS warnings"
echo "============================================"

if [ "$ERRORS" -gt 0 ]; then
  exit 1
fi
