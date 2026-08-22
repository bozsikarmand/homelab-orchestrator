#!/bin/bash
################################################################################
# Nexus Schema Installation Script
# Creates NXS/NXS_LOG users, domain tables (venues, performances, hours,
# assignments), grants, synonyms, application context, packages, and seeds
# demo data. Depends on install-custom-schema.sh (LIB tables must exist).
#
# Environment variables (passed by Terraform):
#   NXS_PASSWORD      — password for NXS schema
#   NXS_LOG_PASSWORD  — password for NXS_LOG schema
#   WORKSPACE_SCHEMA  — workspace schema name (e.g. CENTRAL) for grants/synonyms
################################################################################

set -uo pipefail

# Load secrets rendered by OpenBao Agent (falls back to env vars during transition)
if [[ -f /opt/install/scripts/load-agent-secrets.sh ]]; then
  # shellcheck source=/dev/null
  source /opt/install/scripts/load-agent-secrets.sh
fi

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"

# Log file for remote monitoring (consistent with other DB scripts)
LOG_FILE="/var/log/nexus-schema-install.log"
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

# Read passwords from environment variables
NXS_PASSWORD="${NXS_PASSWORD:-}"
NXS_LOG_PASSWORD="${NXS_LOG_PASSWORD:-}"
WORKSPACE_SCHEMA="${WORKSPACE_SCHEMA:-}"

# Validate
if [[ -z "$NXS_PASSWORD" ]] || [[ -z "$NXS_LOG_PASSWORD" ]]; then
    log_error "NXS_PASSWORD and NXS_LOG_PASSWORD environment variables are required"
    exit 1
fi

# Source Oracle environment
if [[ -f /etc/profile.d/oracle.sh ]]; then
    source /etc/profile.d/oracle.sh
fi

if [[ -z "${ORACLE_HOME:-}" ]]; then
    log_error "ORACLE_HOME is not set. Is Oracle Database installed?"
    exit 1
fi

ORACLE_PDB="${ORACLE_PDB:-FREEPDB1}"
ORACLE_SID="${ORACLE_SID:-FREE}"

NEXUS_SQL_DIR="${SCRIPT_DIR}/sql/nexus"

log_info "Installing Nexus schema"
log_info "  Target PDB: $ORACLE_PDB"
log_info "  Workspace:  $WORKSPACE_SCHEMA"

################################################################################
# Create NXS / NXS_LOG users if they don't exist
################################################################################
log_info "Ensuring NXS and NXS_LOG users exist..."

su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -S / as sysdba <<EOF
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

DECLARE
  v_count NUMBER;
BEGIN
  SELECT COUNT(*) INTO v_count FROM dba_users WHERE username = 'NXS';
  IF v_count = 0 THEN
    EXECUTE IMMEDIATE 'CREATE USER NXS IDENTIFIED BY \"${NXS_PASSWORD//\"/\"\"}\"';
    EXECUTE IMMEDIATE 'GRANT CONNECT, RESOURCE, CREATE TABLE, CREATE SEQUENCE, CREATE PROCEDURE, UNLIMITED TABLESPACE TO NXS';
    DBMS_OUTPUT.PUT_LINE('Created user NXS');
  ELSE
    EXECUTE IMMEDIATE 'ALTER USER NXS IDENTIFIED BY \"${NXS_PASSWORD//\"/\"\"}\"';
    DBMS_OUTPUT.PUT_LINE('Updated NXS password');
  END IF;

  SELECT COUNT(*) INTO v_count FROM dba_users WHERE username = 'NXS_LOG';
  IF v_count = 0 THEN
    EXECUTE IMMEDIATE 'CREATE USER NXS_LOG IDENTIFIED BY \"${NXS_LOG_PASSWORD//\"/\"\"}\"';
    EXECUTE IMMEDIATE 'GRANT CONNECT, RESOURCE, CREATE TABLE, CREATE SEQUENCE, CREATE PROCEDURE, UNLIMITED TABLESPACE TO NXS_LOG';
    DBMS_OUTPUT.PUT_LINE('Created user NXS_LOG');
  ELSE
    EXECUTE IMMEDIATE 'ALTER USER NXS_LOG IDENTIFIED BY \"${NXS_LOG_PASSWORD//\"/\"\"}\"';
    DBMS_OUTPUT.PUT_LINE('Updated NXS_LOG password');
  END IF;
END;
/

COMMIT;
EXIT;
EOF"

rc=$?
if [[ $rc -ne 0 ]]; then
    log_error "Failed to create/update NXS users (exit $rc)"
    exit $rc
fi
log_success "NXS and NXS_LOG users ready"

################################################################################
# Helper: run a single SQL file as sysdba
################################################################################
run_sql_file() {
    local sql_file="$1"
    local filename=$(basename "$sql_file")
    log_info "Running $filename ..."

    # Wrap with SET DEFINE OFF so & characters in comments (e.g. "tracking & Temp")
    # are not interpreted as substitution variables by sqlplus.
    local wrapper_file="/tmp/nexus_sql_wrapper_$$_${filename}.sql"
    {
        echo "WHENEVER SQLERROR EXIT SQL.SQLCODE;"
        echo "SET DEFINE OFF"
        cat "$sql_file"
    } > "$wrapper_file"

    su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -S / as sysdba @$wrapper_file"
    local rc=$?
    rm -f "$wrapper_file"

    if [[ $rc -ne 0 ]]; then
        log_error "$filename failed with exit code $rc"
        exit $rc
    fi

    log_success "$filename completed"
}

################################################################################
# 1. Schema SQL files (tables, grants, synonyms, context, job)
################################################################################
SQL_FILES=("$NEXUS_SQL_DIR"/*.sql)
if [[ ! -f "${SQL_FILES[0]}" ]]; then
    log_error "No .sql files found in $NEXUS_SQL_DIR"
    exit 1
fi

for sql_file in "${SQL_FILES[@]}"; do
    run_sql_file "$sql_file"
done

################################################################################
# Helper: run package SQL (wrap with EXIT so sqlplus does not hang)
################################################################################
run_pkg_file() {
    local pkg_file="$1"
    local filename=$(basename "$pkg_file")
    log_info "Running $filename ..."

    # Package files (.pks/.pkb) do not contain EXIT; — sqlplus would hang
    # waiting for input. Wrap the file in a temp script that appends EXIT.
    # Also SET DEFINE OFF so & in comments is not treated as substitution.
    local wrapper_file="/tmp/nexus_pkg_wrapper_$$_${filename}.sql"
    {
        echo "ALTER SESSION SET CONTAINER = FREEPDB1;"
        if [[ -n "${WORKSPACE_SCHEMA}" ]]; then
            echo "ALTER SESSION SET CURRENT_SCHEMA = ${WORKSPACE_SCHEMA};"
        fi
        echo "WHENEVER SQLERROR EXIT SQL.SQLCODE;"
        echo "SET DEFINE OFF"
        echo "SET ECHO OFF"
        echo "SET VERIFY OFF"
        cat "$pkg_file"
        echo ""
        echo "EXIT;"
    } > "$wrapper_file"

    su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -S / as sysdba @$wrapper_file"
    local rc=$?
    rm -f "$wrapper_file"

    if [[ $rc -ne 0 ]]; then
        log_error "$filename failed with exit code $rc"
        exit $rc
    fi

    log_success "$filename completed"
}

################################################################################
# 2. Package specifications (must come before bodies)
################################################################################
if [[ -d "$NEXUS_SQL_DIR/packages" ]]; then
    PKS_FILES=("$NEXUS_SQL_DIR/packages"/*.pks)
    if [[ -f "${PKS_FILES[0]}" ]]; then
        log_info "Installing package specifications..."
        for pks_file in "${PKS_FILES[@]}"; do
            run_pkg_file "$pks_file"
        done
    fi

    ################################################################################
    # 3. Package bodies
    ################################################################################
    PKB_FILES=("$NEXUS_SQL_DIR/packages"/*.pkb)
    if [[ -f "${PKB_FILES[0]}" ]]; then
        log_info "Installing package bodies..."
        for pkb_file in "${PKB_FILES[@]}"; do
            run_pkg_file "$pkb_file"
        done
    fi
fi

################################################################################
# 4. Seed data (modules, demo data, etc.)
################################################################################
if [[ -d "$NEXUS_SQL_DIR/seed" ]]; then
    SEED_FILES=("$NEXUS_SQL_DIR/seed"/*.sql)
    if [[ -f "${SEED_FILES[0]}" ]]; then
        log_info "Running seed scripts..."
        for seed_file in "${SEED_FILES[@]}"; do
            run_sql_file "$seed_file"
        done
    fi
fi

log_success "Nexus schema installation complete!"
log_info "  Tables:  nxs_venues, nxs_performances, nxs_user_hours, ..."
log_info "  Context: nxs_ctx"
log_info "  Job:     CENTRAL.NXS_VIG_SCRAPER_DAILY"
