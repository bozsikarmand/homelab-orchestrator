#!/usr/bin/env bash
# Oracle Database backup using RMAN (Recovery Manager).
#
# Usage:
#   ./db-backup-rman.sh <backup_dir>
#
# Environment variables:
#   ORACLE_SID     - Oracle SID (default: FREE)

set -euo pipefail

ORACLE_SID="${ORACLE_SID:-FREE}"

if [ $# -lt 1 ]; then
    echo "ERROR: Backup directory required." >&2
    exit 1
fi

BACKUP_DIR="$1"
mkdir -p "$BACKUP_DIR"

# Check if ARCHIVELOG mode is enabled
ARCHIVELOG=$(sudo -u oracle bash -c "
    source /etc/profile.d/oracle.sh 2>/dev/null || true
    echo \"select log_mode from v\$database;\" | sqlplus -s / as sysdba
" 2>&1 | grep -o 'ARCHIVELOG' || true)

if [ "$ARCHIVELOG" != "ARCHIVELOG" ]; then
    echo "ERROR: RMAN backup requires ARCHIVELOG mode. Current mode is not ARCHIVELOG." >&2
    echo "Enable ARCHIVELOG mode first, or use expdp backup instead." >&2
    exit 1
fi

echo "Running RMAN backup..."
sudo -u oracle bash -c "
    source /etc/profile.d/oracle.sh 2>/dev/null || true
    rman target / <<EOF
RUN {
    ALLOCATE CHANNEL c1 DEVICE TYPE DISK FORMAT '${BACKUP_DIR}/%U';
    BACKUP AS COMPRESSED BACKUPSET DATABASE PLUS ARCHIVELOG;
    RELEASE CHANNEL c1;
}
EOF
" 2>&1 | grep -E 'Backup|Error|RMAN-' || true

echo "RMAN backup completed in ${BACKUP_DIR}"
