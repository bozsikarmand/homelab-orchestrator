#!/usr/bin/env bash
# Export APEX applications from the workspace schema in split format.
#
# This script is intended to run on the APEX DB VM as the deploy user.
# It reads the workspace schema password from the OpenBao Agent rendered file
# when available, otherwise expects it as an argument or environment variable.
#
# Usage:
#   ./apex-export.sh [app_id ...]
#
# Environment variables:
#   WORKSPACE      - APEX workspace name (default: CENTRAL)
#   PDB_NAME       - Pluggable database name (default: FREEPDB1)
#   WS_PASSWORD    - Workspace schema password (overrides rendered file)
#   SQLCL          - Path to SQLcl binary (default: /opt/oracle/sqlcl/bin/sql)

set -euo pipefail

WORKSPACE="${WORKSPACE:-CENTRAL}"
PDB_NAME="${PDB_NAME:-FREEPDB1}"
SQLCL="${SQLCL:-/opt/oracle/sqlcl/bin/sql}"

if [ -n "${WS_PASSWORD:-}" ]; then
    PASSWORD="$WS_PASSWORD"
elif [ -f /var/lib/openbao-agent/rendered/workspace-password ]; then
    PASSWORD="$(cat /var/lib/openbao-agent/rendered/workspace-password)"
else
    echo "ERROR: Workspace password not found. Set WS_PASSWORD or ensure OpenBao Agent renders workspace-password." >&2
    exit 1
fi

if [ ! -x "$SQLCL" ]; then
    echo "ERROR: SQLcl not found at $SQLCL" >&2
    exit 1
fi

if [ $# -gt 0 ]; then
    APP_IDS=("$@")
else
    echo "ERROR: No application IDs provided." >&2
    exit 1
fi

EXPORT_DIR="/tmp/apex_export_$(date +%s)"
mkdir -p "$EXPORT_DIR"

for app_id in "${APP_IDS[@]}"; do
    echo "Exporting application $app_id..."
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        cd \"$EXPORT_DIR\"
        rm -rf \"f${app_id}\"
        \"$SQLCL\" -s \"${WORKSPACE}/${PASSWORD}@localhost:1521/${PDB_NAME}\" <<ENDSQL
apex export -applicationid ${app_id} -split -skipExportDate -expOriginalIds
EXIT;
ENDSQL
    " 2>&1 | grep -E 'Exporting|Error|ORA-' || true

    if [ ! -d "$EXPORT_DIR/f${app_id}" ]; then
        echo "ERROR: Export of application $app_id failed or produced no output." >&2
        exit 1
    fi
done

echo "Export directory: $EXPORT_DIR"
