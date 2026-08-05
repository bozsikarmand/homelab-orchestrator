#!/usr/bin/env bash
# Oracle Data Pump restore DRILL.
#
# Proves a backup is actually restorable WITHOUT touching production schemas:
# each dump file is imported into a throwaway <schema>_DRILL user, the object
# count is verified, and the drill user is dropped again.
#
# Usage:
#   ./db-restore-drill.sh <backup_dir> [schema ...]
#
# Environment variables:
#   PDB_NAME       - Pluggable database name (default: FREEPDB1)
#   KEEP_DRILL     - set to 1 to keep drill schemas for inspection (default: drop)
#
# Exit code: 0 when every schema passed, 1 otherwise.
# The final line is always "DRILL RESULT: PASS" or "DRILL RESULT: FAIL".

set -euo pipefail

PDB_NAME="${PDB_NAME:-FREEPDB1}"
KEEP_DRILL="${KEEP_DRILL:-0}"

if [ $# -lt 1 ]; then
    echo "ERROR: Backup directory required." >&2
    exit 1
fi

BACKUP_DIR="$1"
shift || true

if [ $# -gt 0 ]; then
    SCHEMAS=("$@")
else
    # Discover schemas from dump files (<schema>_NN.dmp)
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

run_sql() {
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        echo \"$1\" | sqlplus -s / as sysdba
    "
}

# Oracle directory object for the drill
run_sql "
    create or replace directory orchestrator_drill as '${BACKUP_DIR}';
    grant read, write on directory orchestrator_drill to public;
" 2>&1 | grep -E 'Error|ORA-' || true

overall=0

for schema in "${SCHEMAS[@]}"; do
    drill="${schema}_DRILL"
    echo "=== Drill: ${schema} -> ${drill} ==="

    # Remove any previous drill user, then pre-create with quota so impdp
    # doesn't hit ORA-01950 (no privileges on tablespace).
    run_sql "
        whenever sqlerror continue
        drop user ${drill} cascade;
        whenever sqlerror exit failure
        create user ${drill} identified by \"Drill$(date +%s)\" account lock;
        grant create session, unlimited tablespace to ${drill};
    " 2>&1 | grep -E 'Error|ORA-' || true

    # Import into the drill schema
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        impdp system@localhost:1521/${PDB_NAME} \
            directory=orchestrator_drill \
            dumpfile=${schema}_%U.dmp \
            logfile=${schema}_drill.log \
            schemas=${schema} \
            remap_schema=${schema}:${drill}
    " 2>&1 | grep -E 'Import|Error|ORA-' || true

    # Verify object count
    count="$(run_sql "
        set heading off feedback off echo off pagesize 0
        select count(*) from all_objects where owner = upper('${drill}');
    " | tr -d '[:space:]')"

    if [[ "${count:-0}" =~ ^[0-9]+$ ]] && [ "${count}" -gt 0 ]; then
        echo "DRILL PASS: ${schema} (${count} objects in ${drill})"
    else
        echo "DRILL FAIL: ${schema} (no objects imported into ${drill})"
        overall=1
    fi

    if [ "$KEEP_DRILL" != "1" ]; then
        run_sql "
            whenever sqlerror continue
            drop user ${drill} cascade;
        " 2>&1 | grep -E 'Error|ORA-' || true
        echo "Drill schema ${drill} dropped."
    else
        echo "KEEP_DRILL=1 — drill schema ${drill} left in place."
    fi
done

if [ "$overall" -eq 0 ]; then
    echo "DRILL RESULT: PASS"
else
    echo "DRILL RESULT: FAIL"
fi
exit $overall
