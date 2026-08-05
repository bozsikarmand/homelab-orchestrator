#!/usr/bin/env bash
# Harden APEX HTTPS settings at the instance level.
#
# enable : set REQUIRE_HTTPS = Y — APEX then generates https URLs and sets
#          secure cookies. TLS itself is terminated upstream (Traefik +
#          Cloudflare tunnel), so no on-VM certificate is required.
# status : print the current REQUIRE_HTTPS value.
#
# Usage:
#   ./apex-https-hardening.sh enable
#   ./apex-https-hardening.sh status
#
# Environment variables:
#   SQLCL - Path to SQLcl binary (default: /opt/oracle/sqlcl/bin/sql)

set -euo pipefail

SQLCL="${SQLCL:-/opt/oracle/sqlcl/bin/sql}"
ACTION="${1:-status}"

if [ ! -x "$SQLCL" ]; then
    echo "ERROR: SQLcl not found at $SQLCL" >&2
    exit 1
fi

run_sql() {
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        \"$SQLCL\" -s / as sysdba <<ENDSQL
whenever sqlerror exit failure;
$1
ENDSQL
    "
}

print_status() {
    run_sql "set heading off feedback off echo off
select 'REQUIRE_HTTPS=' || apex_instance_admin.get_parameter('REQUIRE_HTTPS') from dual;"
}

case "$ACTION" in
    enable)
        run_sql "begin
  apex_instance_admin.set_parameter('REQUIRE_HTTPS', 'Y');
  commit;
end;
/"
        print_status
        ;;
    status)
        print_status
        ;;
    *)
        echo "ERROR: Unsupported action: $ACTION (use enable|status)" >&2
        exit 1
        ;;
esac
