#!/usr/bin/env bash
# Oracle Database backup using Data Pump (expdp).
#
# Usage:
#   ./db-backup-expdp.sh <backup_dir> [schema ...]
#
# Environment variables:
#   PDB_NAME       - Pluggable database name (default: FREEPDB1)
#   ORACLE_SID     - Oracle SID (default: FREE)

set -euo pipefail

PDB_NAME="${PDB_NAME:-FREEPDB1}"
ORACLE_SID="${ORACLE_SID:-FREE}"

if [ $# -lt 1 ]; then
    echo "ERROR: Backup directory required." >&2
    exit 1
fi

BACKUP_DIR="$1"
shift || true

if [ $# -gt 0 ]; then
    SCHEMAS=("$@")
else
    echo "ERROR: At least one schema is required." >&2
    exit 1
fi

mkdir -p "$BACKUP_DIR"

# Create Oracle directory object
sudo -u oracle bash -c "
    source /etc/profile.d/oracle.sh 2>/dev/null || true
    echo \"
        create or replace directory orchestrator_backup as '${BACKUP_DIR}';
        grant read, write on directory orchestrator_backup to public;
    \" | sqlplus -s / as sysdba
" 2>&1 | grep -E 'Error|ORA-' || true

# Run expdp for each schema
for schema in "${SCHEMAS[@]}"; do
    echo "Exporting schema ${schema}..."
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        expdp system@localhost:1521/${PDB_NAME} \
            directory=orchestrator_backup \
            dumpfile=${schema}_%U.dmp \
            logfile=${schema}.log \
            schemas=${schema} \
            parallel=2
    " 2>&1 | grep -E 'Export|Error|ORA-' || true
done

echo "Backup completed in ${BACKUP_DIR}"
