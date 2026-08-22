#!/bin/bash
#
# Create APEX Workspace and Developer User
# Creates workspace, schema, and developer user for APEX application development
#
set -uo pipefail

# Load secrets rendered by OpenBao Agent (falls back to env vars during transition)
if [[ -f /opt/install/scripts/load-agent-secrets.sh ]]; then
  # shellcheck source=/dev/null
  source /opt/install/scripts/load-agent-secrets.sh
fi

# Log file for remote monitoring (consistent with other DB scripts)
LOG_FILE="/var/log/workspace-install.log"
exec > >(tee -a "$LOG_FILE") 2>&1

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info() { echo -e "${BLUE}[INFO]${NC} $(date '+%H:%M:%S') $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $(date '+%H:%M:%S') $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $(date '+%H:%M:%S') $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $(date '+%H:%M:%S') $*" >&2; }

# Default values (preserve env vars passed by Terraform)
WORKSPACE_NAME="${WORKSPACE_NAME:-}"
WORKSPACE_PASSWORD="${WORKSPACE_PASSWORD:-}"
DEV_USERNAME="${DEV_USERNAME:-}"
DEV_PASSWORD="${DEV_PASSWORD:-}"
DEV_EMAIL="${DEV_EMAIL:-dev@localhost}"

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --workspace-name) WORKSPACE_NAME="$2"; shift 2 ;;
        --dev-username) DEV_USERNAME="$2"; shift 2 ;;
        --dev-email) DEV_EMAIL="$2"; shift 2 ;;
        *) log_error "Unknown option: $1"; exit 1 ;;
    esac
done

# Read passwords from environment variables (not CLI args — avoids ps visibility)
WORKSPACE_PASSWORD="${WORKSPACE_PASSWORD:-}"
DEV_PASSWORD="${DEV_PASSWORD:-}"

# Validate required parameters
if [[ -z "$WORKSPACE_NAME" ]]; then
    log_info "No workspace name provided, skipping workspace creation"
    exit 0
fi

if [[ -z "$WORKSPACE_PASSWORD" ]]; then
    log_error "WORKSPACE_PASSWORD environment variable is required"
    exit 1
fi

# Source Oracle environment
if [[ -f /etc/profile.d/oracle.sh ]]; then
    source /etc/profile.d/oracle.sh
fi

# Validate Oracle environment
if [[ -z "${ORACLE_HOME:-}" ]]; then
    log_error "ORACLE_HOME is not set. Is Oracle Database installed?"
    exit 1
fi

ORACLE_PDB="${ORACLE_PDB:-FREEPDB1}"
ORACLE_SID="${ORACLE_SID:-FREE}"

log_info "Creating APEX workspace: $WORKSPACE_NAME"
log_info "  Target PDB: $ORACLE_PDB"
[[ -n "$DEV_USERNAME" ]] && log_info "  Developer user: $DEV_USERNAME"

# Security: Escape passwords for Oracle SQL
escape_oracle_password() {
    local password="$1"
    printf '%s' "${password//\'/\'\'}"
}

ESCAPED_WORKSPACE_PASSWORD=$(escape_oracle_password "$WORKSPACE_PASSWORD")
ESCAPED_DEV_PASSWORD=$(escape_oracle_password "$DEV_PASSWORD")

# Create secure temp directory
SECURE_TEMP_DIR=$(mktemp -d -t apex-workspace-XXXXXX)
chmod 700 "$SECURE_TEMP_DIR"
trap 'rm -rf "$SECURE_TEMP_DIR"' EXIT

# Convert workspace name to uppercase for schema name
SCHEMA_NAME=$(echo "$WORKSPACE_NAME" | tr '[:lower:]' '[:upper:]')

# Create workspace SQL script
cat > "$SECURE_TEMP_DIR/create_workspace.sql" << EOSQL
-- APEX Workspace Creation Script
SET ECHO ON
SET SERVEROUTPUT ON SIZE UNLIMITED
WHENEVER SQLERROR CONTINUE

-- Switch to PDB
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

-- Create schema (database user) for workspace
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM dba_users WHERE username = '${SCHEMA_NAME}';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE USER ${SCHEMA_NAME} IDENTIFIED BY "${ESCAPED_WORKSPACE_PASSWORD}"';
        EXECUTE IMMEDIATE 'ALTER USER ${SCHEMA_NAME} DEFAULT TABLESPACE USERS QUOTA UNLIMITED ON USERS';
        EXECUTE IMMEDIATE 'GRANT CONNECT, RESOURCE TO ${SCHEMA_NAME}';
        EXECUTE IMMEDIATE 'GRANT CREATE VIEW, CREATE SEQUENCE, CREATE PROCEDURE, CREATE TRIGGER TO ${SCHEMA_NAME}';
        EXECUTE IMMEDIATE 'GRANT CREATE TABLE, CREATE TYPE, CREATE SYNONYM TO ${SCHEMA_NAME}';
        DBMS_OUTPUT.PUT_LINE('Created schema ${SCHEMA_NAME}');
    ELSE
        DBMS_OUTPUT.PUT_LINE('Schema ${SCHEMA_NAME} already exists');
    END IF;
END;
/

-- Create APEX workspace
DECLARE
    v_workspace_id NUMBER;
BEGIN
    -- Check if workspace exists
    BEGIN
        SELECT workspace_id INTO v_workspace_id
        FROM apex_workspaces
        WHERE workspace = '${WORKSPACE_NAME}';

        DBMS_OUTPUT.PUT_LINE('Workspace ${WORKSPACE_NAME} already exists with ID: ' || v_workspace_id);
    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            -- Create new workspace
            APEX_INSTANCE_ADMIN.ADD_WORKSPACE(
                p_workspace_id   => NULL,
                p_workspace      => '${WORKSPACE_NAME}',
                p_primary_schema => '${SCHEMA_NAME}',
                p_additional_schemas => NULL
            );

            -- Get the new workspace ID
            SELECT workspace_id INTO v_workspace_id
            FROM apex_workspaces
            WHERE workspace = '${WORKSPACE_NAME}';

            DBMS_OUTPUT.PUT_LINE('Created workspace ${WORKSPACE_NAME} with ID: ' || v_workspace_id);
    END;

    COMMIT;
END;
/

EXIT;
EOSQL

# Create developer user SQL script (only if dev username provided)
if [[ -n "$DEV_USERNAME" ]] && [[ -n "$DEV_PASSWORD" ]]; then
    DEV_USERNAME_UPPER=$(echo "$DEV_USERNAME" | tr '[:lower:]' '[:upper:]')

    cat > "$SECURE_TEMP_DIR/create_dev_user.sql" << EOSQL
-- APEX Developer User Creation Script
SET ECHO ON
SET SERVEROUTPUT ON SIZE UNLIMITED
WHENEVER SQLERROR CONTINUE

-- Switch to PDB
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

-- Create developer user in workspace
DECLARE
    v_workspace_id NUMBER;
BEGIN
    -- Get workspace ID
    SELECT workspace_id INTO v_workspace_id
    FROM apex_workspaces
    WHERE workspace = '${WORKSPACE_NAME}';

    -- Set security group to workspace
    APEX_UTIL.SET_SECURITY_GROUP_ID(v_workspace_id);

    -- Check if user exists
    BEGIN
        APEX_UTIL.CREATE_USER(
            p_user_name                    => '${DEV_USERNAME_UPPER}',
            p_email_address                => '${DEV_EMAIL}',
            p_web_password                 => '${ESCAPED_DEV_PASSWORD}',
            p_developer_privs              => 'ADMIN:CREATE:DATA_LOADER:EDIT:HELP:MONITOR:SQL',
            p_default_schema               => '${SCHEMA_NAME}',
            p_change_password_on_first_use => 'N',
            p_account_locked               => 'N'
        );
        DBMS_OUTPUT.PUT_LINE('Created developer user ${DEV_USERNAME_UPPER}');
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLCODE = -20001 THEN
                -- User exists, reset password
                APEX_UTIL.RESET_PASSWORD(
                    p_user_name    => '${DEV_USERNAME_UPPER}',
                    p_new_password => '${ESCAPED_DEV_PASSWORD}'
                );
                DBMS_OUTPUT.PUT_LINE('Reset password for existing user ${DEV_USERNAME_UPPER}');
            ELSE
                DBMS_OUTPUT.PUT_LINE('Error creating user: ' || SQLERRM);
            END IF;
    END;

    COMMIT;
END;
/

EXIT;
EOSQL
fi

# Set permissions
chmod 600 "$SECURE_TEMP_DIR"/*.sql
chown oracle:oinstall "$SECURE_TEMP_DIR"
chown oracle:oinstall "$SECURE_TEMP_DIR"/*.sql

# Run workspace creation
log_info "Creating workspace and schema..."
su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$SECURE_TEMP_DIR/create_workspace.sql" 2>&1 | tee /tmp/create_workspace.log

# Check if workspace was created
WORKSPACE_CHECK=$(su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba << EOF
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};
SELECT COUNT(*) FROM apex_workspaces WHERE workspace = '${WORKSPACE_NAME}';
EOF
" 2>/dev/null | grep -E '^[[:space:]]*[0-9]+[[:space:]]*$' | tr -d ' ' | head -1 || echo "0")

if [[ "$WORKSPACE_CHECK" -eq 0 ]]; then
    log_error "Workspace creation failed"
    cat /tmp/create_workspace.log
    exit 1
fi
log_success "Workspace $WORKSPACE_NAME created successfully"

# Run developer user creation if configured
if [[ -f "$SECURE_TEMP_DIR/create_dev_user.sql" ]]; then
    log_info "Creating developer user..."
    su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$SECURE_TEMP_DIR/create_dev_user.sql" 2>&1 | tee /tmp/create_dev_user.log
    log_success "Developer user $DEV_USERNAME created successfully"
fi

# Persist workspace password for deploy scripts (readable by oracle and deploy users)
PASSWORD_FILE="/opt/oracle/workspace-password"
echo "$WORKSPACE_PASSWORD" > "$PASSWORD_FILE"
chmod 640 "$PASSWORD_FILE"
chown oracle:oinstall "$PASSWORD_FILE"
log_info "Workspace password saved to $PASSWORD_FILE"

# Clear sensitive variables
unset WORKSPACE_PASSWORD
unset DEV_PASSWORD
unset ESCAPED_WORKSPACE_PASSWORD
unset ESCAPED_DEV_PASSWORD

log_success "Workspace setup complete!"
log_info "  Workspace: $WORKSPACE_NAME"
log_info "  Schema: $SCHEMA_NAME"
[[ -n "$DEV_USERNAME" ]] && log_info "  Developer: $DEV_USERNAME"
log_info "  Login URL: /ords/apex"
