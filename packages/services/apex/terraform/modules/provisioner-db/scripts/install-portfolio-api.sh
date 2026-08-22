#!/bin/bash
#
# Install Portfolio API - Phase 1: Create schema and table
# ORDS REST configuration is done post-ORDS install (configure-portfolio-ords.sh)
#
set -euo pipefail

# Load secrets rendered by OpenBao Agent (falls back to env vars during transition)
if [[ -f /opt/install/scripts/load-agent-secrets.sh ]]; then
  # shellcheck source=/dev/null
  source /opt/install/scripts/load-agent-secrets.sh
fi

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

# Log file
LOG_FILE="/var/log/install-portfolio-api.log"
exec > >(tee -a "$LOG_FILE") 2>&1

# Validate Oracle identifier (alphanumeric + underscore, max 128 chars)
validate_oracle_identifier() {
    if ! [[ "$1" =~ ^[A-Za-z][A-Za-z0-9_]{0,127}$ ]]; then
        log_error "Invalid Oracle identifier: $1"
        exit 1
    fi
}

# Configuration
ORACLE_SID="${1:-FREE}"
ORACLE_PDB="${2:-FREEPDB1}"
SCHEMA_NAME="${3:-PORTFOLIO}"

validate_oracle_identifier "$ORACLE_SID"
validate_oracle_identifier "$ORACLE_PDB"
validate_oracle_identifier "$SCHEMA_NAME"

# Read password from environment variable (not CLI args — avoids ps visibility)
SCHEMA_PASSWORD="${PORTFOLIO_SCHEMA_PASSWORD:-}"
if [[ -z "$SCHEMA_PASSWORD" ]]; then
    log_error "PORTFOLIO_SCHEMA_PASSWORD environment variable is required"
    exit 1
fi

# Source Oracle environment
if [[ -f /etc/profile.d/oracle.sh ]]; then
    # shellcheck source=/dev/null
    source /etc/profile.d/oracle.sh
fi

if [[ -z "${ORACLE_HOME:-}" ]]; then
    log_error "ORACLE_HOME is not set. Is Oracle Database installed?"
    exit 1
fi

# Escape password for Oracle SQL (double single quotes)
escape_oracle_password() {
    local password="$1"
    printf '%s' "${password//\'/\'\'}"
}

ESCAPED_PASSWORD=$(escape_oracle_password "$SCHEMA_PASSWORD")
# Also escape & for sqlplus DEFINE substitution (SET ESCAPE ON)
DEFINE_PASSWORD="${ESCAPED_PASSWORD//&/\\&}"

log_info "Installing Portfolio API - Phase 1 (Schema + Table)"
log_info "  SID: $ORACLE_SID"
log_info "  PDB: $ORACLE_PDB"
log_info "  Schema: $SCHEMA_NAME"

# Create secure temp directory for SQL files
TEMP_DIR=$(mktemp -d)
chmod 750 "$TEMP_DIR"
chown oracle:oinstall "$TEMP_DIR"
trap 'rm -rf "$TEMP_DIR"' EXIT

# =============================================================================
# Create schema and table
# =============================================================================
log_info "Creating $SCHEMA_NAME schema and PORTFOLIO_APPS table..."

cat > "$TEMP_DIR/create_schema.sql" << EOSQL
SET ESCAPE ON
SET VERIFY OFF
SET ECHO OFF
SET FEEDBACK OFF
SET HEADING OFF
SET PAGESIZE 0
SET LINESIZE 1000
SET SERVEROUTPUT ON SIZE UNLIMITED
WHENEVER SQLERROR EXIT SQL.SQLCODE

DEFINE schema_pass = '${DEFINE_PASSWORD}'

ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

-- Create schema if not exists
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM dba_users WHERE username = '${SCHEMA_NAME}';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE USER ${SCHEMA_NAME} IDENTIFIED BY "' || '&schema_pass' || '"';
        EXECUTE IMMEDIATE 'GRANT CONNECT, RESOURCE TO ${SCHEMA_NAME}';
        EXECUTE IMMEDIATE 'GRANT UNLIMITED TABLESPACE TO ${SCHEMA_NAME}';
        DBMS_OUTPUT.PUT_LINE('Schema ${SCHEMA_NAME} created');
    ELSE
        DBMS_OUTPUT.PUT_LINE('Schema ${SCHEMA_NAME} already exists');
    END IF;
END;
/

-- Create table
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM all_tables WHERE owner = '${SCHEMA_NAME}' AND table_name = 'PORTFOLIO_APPS';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE '
            CREATE TABLE ${SCHEMA_NAME}.PORTFOLIO_APPS (
                id              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                app_id          NUMBER,
                app_name        VARCHAR2(200) NOT NULL,
                app_description VARCHAR2(4000),
                app_url         VARCHAR2(500),
                image_url       VARCHAR2(500),
                image_blob      BLOB,
                tags            VARCHAR2(500),
                sort_order      NUMBER DEFAULT 0,
                is_published    NUMBER(1) DEFAULT 1,
                published_date  TIMESTAMP DEFAULT SYSTIMESTAMP,
                created_date    TIMESTAMP DEFAULT SYSTIMESTAMP,
                updated_date    TIMESTAMP DEFAULT SYSTIMESTAMP,
                CONSTRAINT portfolio_apps_uk UNIQUE (app_id)
            )
        ';
        DBMS_OUTPUT.PUT_LINE('Table PORTFOLIO_APPS created');
    ELSE
        DBMS_OUTPUT.PUT_LINE('Table PORTFOLIO_APPS already exists');
    END IF;
END;
/

-- Create public API view (only published apps, no sensitive data)
CREATE OR REPLACE VIEW ${SCHEMA_NAME}.PORTFOLIO_APPS_API AS
SELECT
    id,
    app_name,
    app_description,
    app_url,
    image_url,
    tags,
    sort_order,
    published_date
FROM ${SCHEMA_NAME}.PORTFOLIO_APPS
WHERE is_published = 1
ORDER BY sort_order, published_date DESC;

-- Create admin view (all apps, all fields)
CREATE OR REPLACE VIEW ${SCHEMA_NAME}.PORTFOLIO_APPS_ADMIN AS
SELECT
    id,
    app_id,
    app_name,
    app_description,
    app_url,
    image_url,
    tags,
    sort_order,
    is_published,
    published_date,
    created_date,
    updated_date
FROM ${SCHEMA_NAME}.PORTFOLIO_APPS
ORDER BY sort_order, created_date DESC;

-- Trigger: auto-update updated_date on UPDATE
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM all_triggers
    WHERE owner = '${SCHEMA_NAME}' AND trigger_name = 'PA_APPS_BIU';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE '
            CREATE OR REPLACE TRIGGER ${SCHEMA_NAME}.PA_APPS_BIU
            BEFORE UPDATE ON ${SCHEMA_NAME}.PORTFOLIO_APPS
            FOR EACH ROW
            BEGIN
                :NEW.updated_date := SYSTIMESTAMP;
            END;
        ';
        DBMS_OUTPUT.PUT_LINE('Trigger PA_APPS_BIU created');
    ELSE
        DBMS_OUTPUT.PUT_LINE('Trigger PA_APPS_BIU already exists');
    END IF;
END;
/

-- Trigger: set published_date when is_published changes 0 -> 1
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM all_triggers
    WHERE owner = '${SCHEMA_NAME}' AND trigger_name = 'PA_APPS_PUB';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE '
            CREATE OR REPLACE TRIGGER ${SCHEMA_NAME}.PA_APPS_PUB
            BEFORE UPDATE OF is_published ON ${SCHEMA_NAME}.PORTFOLIO_APPS
            FOR EACH ROW
            WHEN (OLD.is_published = 0 AND NEW.is_published = 1)
            BEGIN
                :NEW.published_date := SYSTIMESTAMP;
            END;
        ';
        DBMS_OUTPUT.PUT_LINE('Trigger PA_APPS_PUB created');
    ELSE
        DBMS_OUTPUT.PUT_LINE('Trigger PA_APPS_PUB already exists');
    END IF;
END;
/

COMMIT;
EXIT;
EOSQL

chmod 600 "$TEMP_DIR/create_schema.sql"
chown oracle:oinstall "$TEMP_DIR/create_schema.sql"

su - oracle -c "source /etc/profile.d/oracle.sh && export ORACLE_SID=$ORACLE_SID && sqlplus -s / as sysdba @$TEMP_DIR/create_schema.sql" 2>&1

log_success "Schema and table created"
log_info "ORDS REST configuration will be done after ORDS install (configure-portfolio-ords.sh)"
