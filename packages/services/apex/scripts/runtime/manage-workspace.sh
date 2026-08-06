#!/usr/bin/env bash
# Manage APEX workspaces via apex_instance_admin.
#
# Usage:
#   ./manage-workspace.sh create <workspace_name> [dev_username] [dev_password] [dev_email]
#   ./manage-workspace.sh delete <workspace_name>
#
# Environment variables:
#   PDB_NAME       - Pluggable database name (default: FREEPDB1)
#   SQLCL          - Path to SQLcl binary (default: /opt/oracle/sqlcl/bin/sql)

set -euo pipefail

PDB_NAME="${PDB_NAME:-${ORACLE_PDB:-FREEPDB1}}"
SQLCL="${SQLCL:-/opt/oracle/sqlcl/bin/sql}"

if [ $# -lt 2 ]; then
    echo "ERROR: Action and workspace name required." >&2
    exit 1
fi

ACTION="$1"
WORKSPACE="$2"
DEV_USERNAME="${3:-}"
DEV_PASSWORD="${4:-}"
DEV_EMAIL="${5:-}"

if [ ! -x "$SQLCL" ]; then
    echo "ERROR: SQLcl not found at $SQLCL" >&2
    exit 1
fi

if [ "$ACTION" = "create" ]; then
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        \"$SQLCL\" -s / as sysdba <<ENDSQL
whenever sqlerror exit failure;
alter session set container = ${PDB_NAME};
begin
  apex_instance_admin.add_workspace(
    p_workspace_id   => null,
    p_workspace      => '${WORKSPACE}',
    p_primary_schema => '${WORKSPACE}',
    p_additional_schemas => null
  );
  commit;
end;
/
ENDSQL
    " 2>&1 | grep -E 'Error|ORA-' || true

    if [ -n "$DEV_USERNAME" ] && [ -n "$DEV_PASSWORD" ]; then
        sudo -u oracle bash -c "
            source /etc/profile.d/oracle.sh 2>/dev/null || true
            \"$SQLCL\" -s / as sysdba <<ENDSQL
whenever sqlerror exit failure;
alter session set container = ${PDB_NAME};
begin
  apex_instance_admin.add_user(
    p_workspace_id   => (select workspace_id from apex_workspaces where workspace = '${WORKSPACE}'),
    p_user_name      => '${DEV_USERNAME}',
    p_email_address  => '${DEV_EMAIL:-dev@localhost}',
    p_first_name     => '${DEV_USERNAME}',
    p_last_name      => 'Developer',
    p_description    => 'Developer user',
    p_default_schema => '${WORKSPACE}',
    p_allow_access_to_schemas => '${WORKSPACE}',
    p_account_expiry => null,
    p_account_locked => 'N',
    p_failed_access_attempts => 0,
    p_change_password_on_first_use => 'N',
    p_first_password_use_occurred => 'Y',
    p_web_password   => '${DEV_PASSWORD}'
  );
  commit;
end;
/
ENDSQL
        " 2>&1 | grep -E 'Error|ORA-' || true
    fi

    echo "Workspace '${WORKSPACE}' created."
elif [ "$ACTION" = "delete" ]; then
    sudo -u oracle bash -c "
        source /etc/profile.d/oracle.sh 2>/dev/null || true
        \"$SQLCL\" -s / as sysdba <<ENDSQL
whenever sqlerror exit failure;
alter session set container = ${PDB_NAME};
begin
  apex_instance_admin.remove_workspace(
    p_workspace      => '${WORKSPACE}',
    p_drop_users     => 'Y',
    p_drop_tablespaces => 'N'
  );
  commit;
end;
/
ENDSQL
    " 2>&1 | grep -E 'Error|ORA-' || true

    echo "Workspace '${WORKSPACE}' deleted."
else
    echo "ERROR: Unsupported action: $ACTION" >&2
    exit 1
fi
