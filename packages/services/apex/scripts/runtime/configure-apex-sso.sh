#!/usr/bin/env bash
# Configure Keycloak (OpenID Connect) SSO for APEX apps in a workspace.
#
# APEX has no supported PL/SQL API for *creating* OIDC authentication schemes,
# and direct DML on wwv_flow_* is strictly forbidden. This script therefore:
#
#   enable  — validates the APEX version and workspace, writes the exact
#             builder values to /tmp/apex-sso-<workspace>.txt and prints
#             step-by-step instructions. Finishes with the marker line
#             SSO_MANUAL_STEPS_REQUIRED so the caller knows automation
#             stopped at the supported boundary.
#   disable — prints the steps to switch applications back to APEX Accounts
#             and removes the instruction file.
#
# Usage:
#   SSO_CLIENT_ID=... SSO_CLIENT_SECRET=... SSO_DISCOVERY_URL=... \
#     ./configure-apex-sso.sh enable <workspace>
#   ./configure-apex-sso.sh disable <workspace>
#
# Environment variables:
#   SQLCL - Path to SQLcl binary (default: /opt/oracle/sqlcl/bin/sql)

set -euo pipefail

SQLCL="${SQLCL:-/opt/oracle/sqlcl/bin/sql}"
ACTION="${1:-}"
WORKSPACE="${2:-}"

if [ -z "$ACTION" ] || [ -z "$WORKSPACE" ]; then
    echo "ERROR: Action (enable|disable) and workspace name required." >&2
    exit 1
fi

if [ ! -x "$SQLCL" ]; then
    echo "ERROR: SQLcl not found at $SQLCL" >&2
    exit 1
fi

INFO_FILE="/tmp/apex-sso-${WORKSPACE}.txt"

run_sql() {
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        \"$SQLCL\" -s / as sysdba <<ENDSQL
whenever sqlerror exit failure;
$1
ENDSQL
    "
}

if [ "$ACTION" = "enable" ]; then
    : "${SSO_CLIENT_ID:?SSO_CLIENT_ID required}"
    : "${SSO_CLIENT_SECRET:?SSO_CLIENT_SECRET required}"
    : "${SSO_DISCOVERY_URL:?SSO_DISCOVERY_URL required}"

    # Version check — generic OIDC (Social Sign-In) requires APEX >= 22.1.
    VERSION="$(run_sql "set heading off feedback off echo off pagesize 0
select version_no from apex_release;" | tr -d '[:space:]')"
    echo "Detected APEX version: ${VERSION}"

    MAJOR="${VERSION%%.*}"
    REST="${VERSION#*.}"
    MINOR="${REST%%.*}"
    if [ "${MAJOR:-0}" -lt 22 ] || { [ "${MAJOR:-0}" -eq 22 ] && [ "${MINOR:-0}" -lt 1 ]; }; then
        echo "ERROR: APEX >= 22.1 required for OpenID Connect authentication schemes (found ${VERSION})." >&2
        exit 1
    fi

    # Workspace must exist (apex_workspaces is a documented read-only view).
    WS_FOUND="$(run_sql "set heading off feedback off echo off pagesize 0
select count(*) from apex_workspaces where workspace = upper('${WORKSPACE}');" | tr -d '[:space:]')"
    if [ "${WS_FOUND:-0}" != "1" ]; then
        echo "ERROR: Workspace '${WORKSPACE}' not found." >&2
        exit 1
    fi

    umask 077
    cat > "$INFO_FILE" <<EOF
APEX Keycloak SSO — builder values for workspace '${WORKSPACE}'
================================================================

1. Workspace → App Builder → Workspace Utilities → Web Credentials:
     Static ID        : KEYCLOAK_SSO
     Name             : Keycloak SSO
     Authentication   : Basic Authentication
     Credential ID    : ${SSO_CLIENT_ID}
     Secret           : ${SSO_CLIENT_SECRET}
     Prompt for secret: No
     Valid for URLs   : (leave empty)

2. Per application → Shared Components → Authentication Schemes → Create:
     Based on a pre-configured scheme from the gallery
     → Social Sign-In:
       Name             : Keycloak SSO
       Scheme type      : Social Sign-In
       Credential store : KEYCLOAK_SSO
       Provider         : OpenID Connect Provider (Generic)
       Discovery URL    : ${SSO_DISCOVERY_URL}
       Scope            : openid profile email
       Username attrib. : preferred_username
       Convert username : To Lower Case

3. Make the new scheme current (Authentication Schemes → right-click
   'Keycloak SSO' → Make Current Scheme), then test login in an
   incognito window. Keep APEX Accounts available until verified.
EOF

    cat "$INFO_FILE"
    echo
    echo "Instructions saved to ${INFO_FILE} (mode 600)."
    echo "SSO_MANUAL_STEPS_REQUIRED"

elif [ "$ACTION" = "disable" ]; then
    cat <<EOF
Revert steps for workspace '${WORKSPACE}':

  Per application → Shared Components → Authentication Schemes:
    right-click 'APEX Accounts' → Make Current Scheme, then test login.
  The 'Keycloak SSO' scheme and the KEYCLOAK_SSO web credential can be
  deleted once all applications are switched back.
EOF
    rm -f "$INFO_FILE"

else
    echo "ERROR: Unsupported action: $ACTION (use enable|disable)" >&2
    exit 1
fi
