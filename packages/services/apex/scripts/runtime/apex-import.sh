#!/usr/bin/env bash
# Import APEX applications from split-format export trees into the workspace schema.
#
# This script is intended to run on the APEX DB VM as the deploy user.
# It expects the exported application directories (e.g. f100/) to be present
# in a staging directory, and imports each application via SQLcl.
#
# Usage:
#   ./apex-import.sh <staging_dir> [app_id ...]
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

if [ $# -lt 1 ]; then
    echo "ERROR: Staging directory required." >&2
    exit 1
fi

STAGING_DIR="$1"
shift || true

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
    # Discover applications from directories named f<number>
    APP_IDS=()
    for dir in "$STAGING_DIR"/f*/; do
        if [ -d "$dir" ]; then
            app_id=$(basename "$dir" | sed 's/^f//')
            if [[ "$app_id" =~ ^[0-9]+$ ]]; then
                APP_IDS+=("$app_id")
            fi
        fi
    done
fi

if [ ${#APP_IDS[@]} -eq 0 ]; then
    echo "ERROR: No application directories found in $STAGING_DIR" >&2
    exit 1
fi

for app_id in "${APP_IDS[@]}"; do
    app_dir="$STAGING_DIR/f${app_id}"
    if [ ! -d "$app_dir" ]; then
        echo "ERROR: Application directory not found: $app_dir" >&2
        exit 1
    fi

    echo "Importing application $app_id..."
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        cd \"$app_dir\"
        \"$SQLCL\" -s \"${WORKSPACE}/${PASSWORD}@localhost:1521/${PDB_NAME}\" <<ENDSQL
@install.sql
EXIT;
ENDSQL
    " 2>&1 | grep -E 'Installing|Error|ORA-' || true
done

echo "Import complete."
