#!/usr/bin/env bash
#
# Post-deploy automation for the homelab stack. Runs ON THE BOOTSTRAP VM
# (it has SSH access to all service VMs) and is fully idempotent — every step
# checks current state first and skips work that is already done.
#
# Steps:
#   1. Orchestrator setup wizard (via setup-orchestrator.sh on the orchestrator
#      VM, loopback API URL, secrets read from OpenBao) — skipped when the API
#      reports setup complete.
#   2. secrets.openbao SystemConfig row (AppRole token + OpenBao URL) so
#      /health/ready returns 200.
#   3. Keycloak realm admin user (admin@<domain>) with the realm `admin` role,
#      and the oidcSubject link in the orchestrator DB so the bootstrap admin
#      lands on the existing account when logging in via SSO.
#
# Required environment (deploy-from-bootstrap.sh exports these; defaults match
# a standard deploy):
#   ORCHESTRATOR_IP OPENBAO_IP KEYCLOAK_IP POSTGRES_IP POSTGRES_PORT
#   PM_API_URL PM_API_TOKEN_ID PM_API_TOKEN_SECRET
#   ORCHESTRATOR_ADMIN_NAME ORCHESTRATOR_ADMIN_EMAIL ORCHESTRATOR_ORG_NAME
#   REPO_ROOT (bootstrap checkout of homelab-orchestrator)
#
set -euo pipefail

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
ORCHESTRATOR_IP="${ORCHESTRATOR_IP:-192.168.100.150}"
OPENBAO_IP="${OPENBAO_IP:-192.168.100.101}"
KEYCLOAK_IP="${KEYCLOAK_IP:-192.168.100.102}"
POSTGRES_IP="${POSTGRES_IP:-192.168.100.105}"
POSTGRES_PORT="${POSTGRES_PORT:-5433}"
KEYCLOAK_REALM="${KEYCLOAK_REALM:-homelab}"
KC_CLIENT_ID="${KC_CLIENT_ID:-homelab-orchestrator}"

PM_API_URL="${PM_API_URL:-https://192.168.1.156:8006/api2/json}"
PM_API_TOKEN_ID="${PM_API_TOKEN_ID:-deploy@pve!TerraformDeploy}"
PM_API_TOKEN_SECRET="${PM_API_TOKEN_SECRET:?PM_API_TOKEN_SECRET is required}"

ORCHESTRATOR_ADMIN_NAME="${ORCHESTRATOR_ADMIN_NAME:-Admin}"
ORCHESTRATOR_ADMIN_EMAIL="${ORCHESTRATOR_ADMIN_EMAIL:-}"
ORCHESTRATOR_ORG_NAME="${ORCHESTRATOR_ORG_NAME:-Homelab}"

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

# Strip the /api2/json suffix — the orchestrator provider appends it itself.
PM_ENDPOINT_BASE="${PM_API_URL%/api2/json}"

log()  { echo "[POST-DEPLOY] $*"; }
fail() { echo "[POST-DEPLOY][ERROR] $*" >&2; exit 1; }

# ---------------------------------------------------------------------------
# SSH helper (same shape as deploy-from-bootstrap.sh run_on)
# ---------------------------------------------------------------------------
# SSH to a service VM. Defaults suit running ON the bootstrap VM; from a
# workstation set POST_DEPLOY_SSH_KEY and POST_DEPLOY_JUMP instead:
#   POST_DEPLOY_SSH_KEY=~/.ssh/terraform-deploy \
#   POST_DEPLOY_JUMP='ssh -i ~/.ssh/homeserver.pub -W %h:%p root@192.168.1.156' \
#     bash scripts/post-deploy.sh
SSH_KEY="${POST_DEPLOY_SSH_KEY:-/home/deploy/.ssh/id_rsa}"
JUMP="${POST_DEPLOY_JUMP:-}"

# OpenBao reachability: on the bootstrap VM it is direct; from a workstation
# (POST_DEPLOY_SSH_KEY set) open a background SSH tunnel and talk to it over
# localhost instead.
OPENBAO_IP="${OPENBAO_IP:-192.168.100.101}"
if [[ -n "${POST_DEPLOY_SSH_KEY:-}" ]]; then
  ssh -N -i "$SSH_KEY" -o BatchMode=yes -o IdentitiesOnly=yes \
      -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null \
      -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
      ${JUMP:+-o "ProxyCommand=$JUMP"} -L 18200:127.0.0.1:8200 \
      "deploy@${OPENBAO_IP}" 2>/dev/null &
  TUN_PID=$!
  trap 'kill "$TUN_PID" 2>/dev/null || true' EXIT
  BAO_BASE="https://127.0.0.1:18200"   # OpenBao serves TLS even on loopback; bao() curls with -k
  READY=000
  for _ in $(seq 1 10); do
    READY=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$BAO_BASE/v1/sys/health" 2>/dev/null || echo 000)
    [[ "$READY" != "000" ]] && break
    sleep 1
  done
  [[ "$READY" != "000" ]] || fail "Could not open OpenBao SSH tunnel"
else
  BAO_BASE="https://${OPENBAO_IP}:8200"
fi
run_on() {
  local host="$1"; shift
  local -a opts=(
      -i "$SSH_KEY"
      -o IdentitiesOnly=yes
      -o StrictHostKeyChecking=accept-new
      -o UserKnownHostsFile=/dev/null
      -o ServerAliveInterval=30
      -o ServerAliveCountMax=3
  )
  [[ -n "$JUMP" ]] && opts+=(-o "ProxyCommand=$JUMP")
  ssh "${opts[@]}" "deploy@${host}" "$@"
}

# ---------------------------------------------------------------------------
# OpenBao helpers
# ---------------------------------------------------------------------------
bao() { # bao <method> <path> [data]
  local method="$1" path="$2" data="${3:-}"
  if [[ -n "$data" ]]; then
    curl -sk -X "$method" -H "X-Vault-Token: $ROOT_TOKEN" -H "Content-Type: application/json" \
      -d "$data" "$BAO_BASE/v1${path}"
  else
    curl -sk -X "$method" -H "X-Vault-Token: $ROOT_TOKEN" "$BAO_BASE/v1${path}"
  fi
}

bao_secret() { # bao_secret <name> -> value (empty when missing)
  bao GET "/secret/data/orchestrator/platform/${1}" \
    | python3 -c "import sys,json
try:
    d=json.load(sys.stdin)['data']['data']
    print(list(d.values())[0])
except Exception:
    pass"
}

# infrastructure subtree (security-follow-ups #3): root-only reads, the
# scoped reader must never see these
bao_secret_infra() {
  bao GET "/secret/data/orchestrator/infra/${1}" \
    | python3 -c "import sys,json
try:
    d=json.load(sys.stdin)['data']['data']
    print(list(d.values())[0])
except Exception:
    pass"
}

ROOT_TOKEN="$(run_on "$OPENBAO_IP" 'jq -r .root_token /home/deploy/.openbao/init-output.json')"
[[ -n "$ROOT_TOKEN" && "$ROOT_TOKEN" != "null" ]] || fail "Could not read OpenBao root token"

[[ -n "$ORCHESTRATOR_ADMIN_EMAIL" ]] || ORCHESTRATOR_ADMIN_EMAIL="$(bao_secret orchestrator_admin_email)"
[[ -n "$ORCHESTRATOR_ADMIN_EMAIL" ]] || fail "ORCHESTRATOR_ADMIN_EMAIL not set and not in OpenBao"

# ---------------------------------------------------------------------------
# Step 1: orchestrator setup wizard
# ---------------------------------------------------------------------------
SETUP_STATUS="$(run_on "$ORCHESTRATOR_IP" 'curl -s http://127.0.0.1:3003/api/setup/status' 2>/dev/null || true)"
if echo "$SETUP_STATUS" | python3 -c "import sys,json; d=json.load(sys.stdin); sys.exit(0 if d.get('isComplete') else 1)" 2>/dev/null; then
  log "Orchestrator setup already complete — skipping wizard"
else
  log "Running orchestrator setup wizard on ${ORCHESTRATOR_IP} ..."
  ADMIN_PW_SETUP="$(bao_secret orchestrator_admin_password)"
  [[ -n "$ADMIN_PW_SETUP" ]] || fail "orchestrator_admin_password missing in OpenBao"
  # Drive the setup REST API via the committed setup-api.sh script. Values
  # travel in an env file built with printf %q (binary-safe, no remote shell
  # interpolation) — never inline in a command line.
  SETUP_WORK="$(mktemp -d)"
  {
    printf 'SETUP_ADMIN_NAME=%q\n' "$ORCHESTRATOR_ADMIN_NAME"
    printf 'SETUP_ADMIN_EMAIL=%q\n' "$ORCHESTRATOR_ADMIN_EMAIL"
    printf 'SETUP_ADMIN_PASSWORD=%q\n' "$ADMIN_PW_SETUP"
    printf 'SETUP_ORG_NAME=%q\n' "$ORCHESTRATOR_ORG_NAME"
    printf 'SETUP_PVE_ENDPOINT=%q\n' "$PM_ENDPOINT_BASE"
    printf 'SETUP_PVE_TOKEN_ID=%q\n' "$PM_API_TOKEN_ID"
    printf 'SETUP_PVE_TOKEN_SECRET=%q\n' "$PM_API_TOKEN_SECRET"
  } > "$SETUP_WORK/setup-env.sh"
  run_on "$ORCHESTRATOR_IP" 'cat > /tmp/setup-env.sh && chmod 700 /tmp/setup-env.sh' < "$SETUP_WORK/setup-env.sh" \
    || fail "Failed to upload setup env file"
  run_on "$ORCHESTRATOR_IP" 'cat > /tmp/setup-api.sh && chmod 700 /tmp/setup-api.sh' < "$REPO_ROOT/scripts/setup-api.sh" \
    || fail "Failed to upload setup script"
  SETUP_OUT="$(run_on "$ORCHESTRATOR_IP" 'set -a; . /tmp/setup-env.sh; set +a; bash /tmp/setup-api.sh; rc=$?; rm -f /tmp/setup-api.sh /tmp/setup-env.sh; exit $rc')" \
    || fail "Setup wizard failed: $SETUP_OUT"
  echo "$SETUP_OUT" | grep -q 'SETUP-OK' || fail "Setup wizard did not complete: $SETUP_OUT"
  rm -rf "$SETUP_WORK"
  log "Setup wizard finished"
fi

# ---------------------------------------------------------------------------
# Step 2: secrets.openbao SystemConfig
# ---------------------------------------------------------------------------
DB_PASSWORD="$(bao_secret_infra orchestrator_db_password)"
[[ -n "$DB_PASSWORD" ]] || fail "orchestrator_db_password missing in OpenBao"

PSQL="podman exec homelab-api env PGPASSWORD='$DB_PASSWORD' psql -h $POSTGRES_IP -p $POSTGRES_PORT -U orchestrator -d orchestrator"
PSQL_IN="podman exec -i homelab-api env PGPASSWORD='$DB_PASSWORD' psql -h $POSTGRES_IP -p $POSTGRES_PORT -U orchestrator -d orchestrator"

# Reuse the stored token while it is still valid; mint a new one otherwise.
# ($$ quoting avoids single quotes inside the remote command.)
EXISTING="$(printf '%s' "SELECT value::jsonb->>'token' FROM system_config WHERE key='secrets.openbao';" \
  | run_on "$ORCHESTRATOR_IP" "$PSQL_IN -tA" 2>/dev/null | tr -d '[:space:]' || true)"
TOK=""
if [[ -n "$EXISTING" ]]; then
  CODE="$(curl -sk -o /dev/null -w '%{http_code}' -H "X-Vault-Token: $EXISTING" "$BAO_BASE/v1/auth/token/lookup-self")"
  [[ "$CODE" == "200" ]] && TOK="$EXISTING"
fi
if [[ -z "$TOK" ]]; then
  log "Minting new OpenBao AppRole token"
  RID="$(run_on "$OPENBAO_IP" 'jq -r .role_id /home/deploy/.openbao/approle-credentials.json')"
  SID="$(run_on "$OPENBAO_IP" 'jq -r .secret_id /home/deploy/.openbao/approle-credentials.json')"
  TOK="$(curl -sk -X POST -d "{\"role_id\":\"$RID\",\"secret_id\":\"$SID\"}" \
    "$BAO_BASE/v1/auth/approle/login" | python3 -c "import sys,json; print(json.load(sys.stdin)['auth']['client_token'])")"
  [[ -n "$TOK" ]] || fail "AppRole login failed"
else
  log "Existing secrets.openbao token still valid — reusing it"
fi

SQL="INSERT INTO system_config (id, key, value, \"updatedAt\")
VALUES (gen_random_uuid(), 'secrets.openbao',
  '{\"url\":\"https://${OPENBAO_IP}:8200\",\"token\":\"${TOK}\"}'::jsonb, now())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, \"updatedAt\" = now();"

printf '%s\n' "$SQL" \
  | run_on "$ORCHESTRATOR_IP" "$PSQL_IN -v ON_ERROR_STOP=1" \
  || fail "Failed to write secrets.openbao"

READY="$(run_on "$ORCHESTRATOR_IP" 'curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3003/health/ready')"
log "Orchestrator /health/ready: $READY"
[[ "$READY" == "200" ]] || fail "Readiness check failed after secrets.openbao insert"

# ---------------------------------------------------------------------------
# Step 3: Keycloak realm admin + OIDC link
# ---------------------------------------------------------------------------
# Authenticate with the homelab-deploy-admin SERVICE ACCOUNT (client
# credentials): the master bootstrap admin is removed by Keycloak 26 once
# a permanent admin exists, and realm users cannot pass the realm's
# mandatory OTP via direct grant.
KC_CLIENT_SECRET="$(bao_secret_infra keycloak_admin_client_secret)"
[[ -n "$KC_CLIENT_SECRET" ]] || fail "keycloak_admin_client_secret missing in OpenBao"

# Realm admin temp password: generate once, keep it in OpenBao.
KC_USER_PW="$(bao_secret keycloak_realm_admin_password)"
if [[ -z "$KC_USER_PW" ]]; then
  KC_USER_PW="$(openssl rand -base64 24 | tr -dc 'a-zA-Z0-9' | head -c 24)"
  bao POST "/secret/data/orchestrator/platform/keycloak_realm_admin_password" \
    "{\"data\":{\"value\":\"$KC_USER_PW\"}}" >/dev/null
  log "Generated realm admin password and stored it in OpenBao (keycloak_realm_admin_password)"
fi

# Run kcadm via a generated script on the keycloak VM — values are written to
# the file with single-quote escaping, never interpolated into a remote shell
# command line (remote expansion would mangle $ and special characters).
KC_WORK="$(mktemp -d)"
cat > "$KC_WORK/kc-run.sh" <<KCEOF
#!/bin/bash
set -e
KC=/opt/keycloak/bin/kcadm.sh
KC() { podman exec keycloak \$KC "\$@"; }
KC config credentials --server http://127.0.0.1:8080 --realm '$KEYCLOAK_REALM' \
  --client homelab-deploy-admin --secret '$KC_CLIENT_SECRET' >/dev/null 2>&1 || exit 10
KUID=\$(KC get users -r '$KEYCLOAK_REALM' -q 'email=$ORCHESTRATOR_ADMIN_EMAIL' \
  --fields id --format csv --noquotes 2>/dev/null | head -n 1 | tr -d '[:space:]')
if [[ -z "\$KUID" ]]; then
  KUID=\$(KC create users -r '$KEYCLOAK_REALM' \
    -s 'username=$ORCHESTRATOR_ADMIN_EMAIL' -s 'email=$ORCHESTRATOR_ADMIN_EMAIL' \
    -s emailVerified=true -s enabled=true -s 'firstName=$ORCHESTRATOR_ADMIN_NAME' --id)
  echo "CREATED \$KUID"
else
  echo "EXISTS \$KUID"
fi
KC set-password -r '$KEYCLOAK_REALM' --userid "\$KUID" \
  --new-password '$KC_USER_PW' --temporary >/dev/null
if KC add-roles -r '$KEYCLOAK_REALM' --uid "\$KUID" --rolename admin >/dev/null 2>&1; then
  echo "ROLE_ASSIGNED"
else
  echo "ROLE_ALREADY"
fi
echo "SUB \$KUID"
KCEOF

KC_OUT="$(run_on "$KEYCLOAK_IP" "bash -s" < "$KC_WORK/kc-run.sh")" || fail "Keycloak user provisioning failed"
echo "$KC_OUT" | grep -q '^SUB ' || fail "Keycloak script did not return a user id"
KUID="$(echo "$KC_OUT" | awk '/^SUB /{print $2}')"
echo "$KC_OUT" | grep -q '^CREATED' && log "Created Keycloak realm user $ORCHESTRATOR_ADMIN_EMAIL ($KUID)"
echo "$KC_OUT" | grep -q '^EXISTS' && log "Keycloak realm user already exists ($KUID)"

printf '%s' "UPDATE users SET \"oidcSubject\" = '$KUID' WHERE email = '$ORCHESTRATOR_ADMIN_EMAIL';" \
  | run_on "$ORCHESTRATOR_IP" "$PSQL_IN -v ON_ERROR_STOP=1" \
  || fail "Failed to link oidcSubject"

log "oidcSubject linked for $ORCHESTRATOR_ADMIN_EMAIL"
# Enforce MFA for the organisation: without it the UI never shows the TOTP
# enrolment wizard (MfaEnrollmentGate) and accounts stay password-only.
printf '%s' 'UPDATE organizations SET "requireMfa" = true;' \
  | run_on "$ORCHESTRATOR_IP" "$PSQL_IN -v ON_ERROR_STOP=1" \
  || fail "Failed to enable org MFA enforcement"
log "Organisation MFA enforcement enabled (requireMfa=true)"

# ---------------------------------------------------------------------------
# Step 4: transactional email (SMTP)
# ---------------------------------------------------------------------------
# The Resend/API key lives in OpenBao (stored by deploy-from-bootstrap from
# the smtp_api_key config key). Without it, email stays unconfigured - this
# step simply skips.
SMTP_PASS_VALUE="$(bao_secret smtp_pass || true)"
if [[ -z "$SMTP_PASS_VALUE" ]]; then
  log "No smtp_pass in OpenBao - skipping SMTP configuration"
else
  SMTP_HOST_VALUE="${SMTP_HOST:-smtp.resend.com}"
  SMTP_PORT_VALUE="${SMTP_PORT:-465}"
  SMTP_USER_VALUE="${SMTP_USER:-resend}"
  SMTP_FROM_VALUE="${SMTP_FROM:-noreply@apex.armands.dev}"
  log "Configuring SMTP (${SMTP_HOST_VALUE}:${SMTP_PORT_VALUE}, from ${SMTP_FROM_VALUE})"
  SMTP_WORK="$(mktemp -d)"
  {
    printf 'SMTP_CFG_HOST=%q\n' "$SMTP_HOST_VALUE"
    printf 'SMTP_CFG_PORT=%q\n' "$SMTP_PORT_VALUE"
    printf 'SMTP_CFG_USER=%q\n' "$SMTP_USER_VALUE"
    printf 'SMTP_CFG_FROM=%q\n' "$SMTP_FROM_VALUE"
    printf 'SMTP_CFG_PASS=%q\n' "$SMTP_PASS_VALUE"
    printf 'PGPASSWORD=%q\n' "$DB_PASSWORD"
    printf 'POSTGRES_IP=%q\n' "$POSTGRES_IP"
    printf 'POSTGRES_PORT=%q\n' "$POSTGRES_PORT"
  } > "$SMTP_WORK/smtp-env.sh"
  run_on "$ORCHESTRATOR_IP" 'cat > /tmp/smtp-env.sh && chmod 700 /tmp/smtp-env.sh' < "$SMTP_WORK/smtp-env.sh" \
    || fail "Failed to upload SMTP env file"
  run_on "$ORCHESTRATOR_IP" 'cat > /tmp/smtp-sql.py && chmod 700 /tmp/smtp-sql.py' < "$REPO_ROOT/scripts/smtp-config-sql.py" \
    || fail "Failed to upload SMTP SQL generator"
  run_on "$ORCHESTRATOR_IP" 'set -a; . /tmp/smtp-env.sh; set +a; python3 /tmp/smtp-sql.py | podman exec -i homelab-api env PGPASSWORD="$PGPASSWORD" psql -h "$POSTGRES_IP" -p "$POSTGRES_PORT" -U orchestrator -d orchestrator -v ON_ERROR_STOP=1; rc=$?; rm -f /tmp/smtp-env.sh /tmp/smtp-sql.py; exit $rc' \
    || fail "Failed to write SMTP config"
  rm -rf "$SMTP_WORK"
  run_on "$ORCHESTRATOR_IP" 'podman restart homelab-api >/dev/null' || fail "Failed to restart API after SMTP config"
  READY=000
  for _ in $(seq 1 30); do
    READY="$(run_on "$ORCHESTRATOR_IP" 'curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3003/health/ready' 2>/dev/null || echo 000)"
    [[ "$READY" == "200" ]] && break
    sleep 5
  done
  [[ "$READY" == "200" ]] || fail "API not ready after SMTP restart"
  log "SMTP configured and API healthy"
fi



log "Post-deploy complete."
log "  Orchestrator admin:  $ORCHESTRATOR_ADMIN_EMAIL"
log "  Keycloak temp password for that user is in OpenBao: keycloak_realm_admin_password (forces change at first login)"

# ---------------------------------------------------------------------------
# FDE recovery-key escrow mirror (ADR-005): OpenBao -> local -> BWS for every
# FDE-enabled workspace. Tolerant on purpose — a failure here must not abort
# the post-deploy, but it must be loud (the keys only exist in OpenBao until
# this runs; re-run scripts/fde-keys.sh sync-openbao any time).
# ---------------------------------------------------------------------------
log "Mirroring FDE recovery keys to BWS (fde-keys.sh sync-openbao)..."
if "$REPO_ROOT/scripts/fde-keys.sh" sync-openbao; then
  log "FDE recovery-key mirror complete"
else
  log "WARN: FDE recovery-key mirror incomplete — run scripts/fde-keys.sh sync-openbao manually"
fi
