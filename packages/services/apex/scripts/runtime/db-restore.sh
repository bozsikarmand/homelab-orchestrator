#!/usr/bin/env bash
# Oracle Database restore using Data Pump (impdp) and APEX import.
#
# Usage:
#   ./db-restore.sh <backup_dir> [schema ...]
#
# Environment variables:
#   PDB_NAME       - Pluggable database name (default: FREEPDB1)

set -euo pipefail

PDB_NAME="${PDB_NAME:-FREEPDB1}"

if [ $# -lt 1 ]; then
    echo "ERROR: Backup directory required." >&2
    exit 1
fi

BACKUP_DIR="$1"
shift || true

if [ $# -gt 0 ]; then
    SCHEMAS=("$@")
else
    # Discover schemas from dump files
    SCHEMAS=()
    for f in "$BACKUP_DIR"/*.dmp; do
        if [ -f "$f" ]; then
            base=$(basename "$f" .dmp)
            schema="${base%%_*}"
            if [[ ! " ${SCHEMAS[@]} " =~ " ${schema} " ]]; then
                SCHEMAS+=("$schema")
            fi
        fi
    done
fi

if [ ${#SCHEMAS[@]} -eq 0 ]; then
    echo "ERROR: No dump files found in ${BACKUP_DIR}" >&2
    exit 1
fi

# Create Oracle directory object
sudo -u oracle bash -c "
    source /etc/profile.d/oracle.sh 2>/dev/null || true
    echo \"
        create or replace directory orchestrator_restore as '${BACKUP_DIR}';
        grant read, write on directory orchestrator_restore to public;
    \" | sqlplus -s / as sysdba
" 2>&1 | grep -E 'Error|ORA-' || true

# Run impdp for each schema
for schema in "${SCHEMAS[@]}"; do
    echo "Importing schema ${schema}..."
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        impdp system@localhost:1521/${PDB_NAME} \
            directory=orchestrator_restore \
            dumpfile=${schema}_%U.dmp \
            logfile=${schema}_restore.log \
            schemas=${schema} \
            table_exists_action=replace
    " 2>&1 | grep -E 'Import|Error|ORA-' || true
done

echo "Restore completed from ${BACKUP_DIR}"
