#!/usr/bin/env bash
# Enable/disable/status Oracle Enterprise Manager Express (EM Express).
#
# EM Express is served over HTTPS per container (CDB + PDB) on EM_PORT.
# The port is opened/closed in firewalld to match.
#
# Usage:
#   ./em-express.sh enable
#   ./em-express.sh disable
#   ./em-express.sh status
#
# Environment variables:
#   PDB_NAME       - Pluggable database name (default: FREEPDB1)
#   SQLCL          - Path to SQLcl binary (default: /opt/oracle/sqlcl/bin/sql)
#   EM_PORT        - HTTPS port for EM Express (default: 5500)

set -euo pipefail

PDB_NAME="${PDB_NAME:-FREEPDB1}"
SQLCL="${SQLCL:-/opt/oracle/sqlcl/bin/sql}"
EM_PORT="${EM_PORT:-5500}"

if [ $# -lt 1 ]; then
    echo "ERROR: Action required (enable|disable|status)." >&2
    exit 1
fi

ACTION="$1"

if [ ! -x "$SQLCL" ]; then
    echo "ERROR: SQLcl not found at $SQLCL" >&2
    exit 1
fi

# Escalate for firewalld only when not already root (the API route runs
# this script via `sudo bash`).
SUDO=""
if [ "$(id -u)" -ne 0 ]; then
    SUDO="sudo"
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

case "$ACTION" in
    enable)
        run_sql "exec DBMS_XDB_CONFIG.sethttpsport(${EM_PORT});
alter session set container = ${PDB_NAME};
exec DBMS_XDB_CONFIG.sethttpsport(${EM_PORT});"
        $SUDO firewall-cmd --add-port="${EM_PORT}/tcp" --permanent >/dev/null
        $SUDO firewall-cmd --reload >/dev/null
        echo "EM Express enabled on https port ${EM_PORT} (CDB + ${PDB_NAME})."
        ;;
    disable)
        run_sql "exec DBMS_XDB_CONFIG.sethttpsport(0);
alter session set container = ${PDB_NAME};
exec DBMS_XDB_CONFIG.sethttpsport(0);"
        $SUDO firewall-cmd --remove-port="${EM_PORT}/tcp" --permanent >/dev/null || true
        $SUDO firewall-cmd --reload >/dev/null || true
        echo "EM Express disabled."
        ;;
    status)
        run_sql "set heading off feedback off echo off
select 'CDB https port: ' || DBMS_XDB_CONFIG.gethttpsport() from dual;
alter session set container = ${PDB_NAME};
select 'PDB https port: ' || DBMS_XDB_CONFIG.gethttpsport() from dual;"
        ;;
    *)
        echo "ERROR: Unsupported action: $ACTION" >&2
        exit 1
        ;;
esac
