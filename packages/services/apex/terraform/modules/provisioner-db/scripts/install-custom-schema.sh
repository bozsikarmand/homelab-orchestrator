#!/bin/bash
################################################################################
# Custom Schema Installation Script for Production
# Installs Java classes, migration scripts, PL/SQL packages, and tables
#
# Schema Structure:
#   - LIB: Base tables (lib_users, lib_applications, etc.)
#   - LIB_LOG: Audit/log tables
#   - WORKSPACE (e.g., CENTRAL): Java classes, PL/SQL packages, views, synonyms
################################################################################

# IMPORTANT: -e is critical here. The migration step uses sqlplus which can
# fail with ORA-#### errors that bash would otherwise discard, leaving the
# install pipeline reporting success on broken deploys (LIB / LIB_LOG users
# missing despite "completed" status). With -e, any non-zero return from a
# step (including run_migrations) halts the script and surfaces the failure
# all the way up to the terraform job log.
set -euo pipefail

# Load secrets rendered by OpenBao Agent (falls back to env vars during transition)
if [[ -f /opt/install/scripts/load-agent-secrets.sh ]]; then
  # shellcheck source=/dev/null
  source /opt/install/scripts/load-agent-secrets.sh
fi

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"

# Log file for remote monitoring (consistent with other DB scripts)
LOG_FILE="/var/log/custom-schema-install.log"
exec > >(tee -a "$LOG_FILE") 2>&1

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info() { echo -e "${BLUE}[INFO]${NC} $(date '+%H:%M:%S') $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $(date '+%H:%M:%S') $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $(date '+%H:%M:%S') $*" >&2; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $(date '+%H:%M:%S') $*"; }

# Default values (preserve env vars passed by Terraform)
WORKSPACE_SCHEMA="${WORKSPACE_SCHEMA:-}"
WORKSPACE_PASSWORD="${WORKSPACE_PASSWORD:-}"
LIB_PASSWORD="${LIB_PASSWORD:-}"
LIB_LOG_PASSWORD="${LIB_LOG_PASSWORD:-}"
NXS_PASSWORD="${NXS_PASSWORD:-}"
NXS_LOG_PASSWORD="${NXS_LOG_PASSWORD:-}"
DEV_USERNAME="${DEV_USERNAME:-}"
DEV_PASSWORD="${DEV_PASSWORD:-}"
DEV_EMAIL="${DEV_EMAIL:-dev@localhost}"

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --workspace-schema) WORKSPACE_SCHEMA="$2"; shift 2 ;;
        --dev-username) DEV_USERNAME="$2"; shift 2 ;;
        --dev-email) DEV_EMAIL="$2"; shift 2 ;;
        *) log_error "Unknown option: $1"; exit 1 ;;
    esac
done

# Read passwords from environment variables (not CLI args — avoids ps visibility)
WORKSPACE_PASSWORD="${WORKSPACE_PASSWORD:-}"
LIB_PASSWORD="${LIB_PASSWORD:-}"
LIB_LOG_PASSWORD="${LIB_LOG_PASSWORD:-}"
DEV_PASSWORD="${DEV_PASSWORD:-}"

# Validate required parameters
if [[ -z "$WORKSPACE_SCHEMA" ]]; then
    log_info "No workspace schema provided, skipping custom schema installation"
    exit 0
fi

if [[ -z "$WORKSPACE_PASSWORD" ]] || [[ -z "$LIB_PASSWORD" ]] || [[ -z "$LIB_LOG_PASSWORD" ]]; then
    log_error "WORKSPACE_PASSWORD, LIB_PASSWORD, LIB_LOG_PASSWORD environment variables are required"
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

# SQL directories
SQL_DIR="${SCRIPT_DIR}/sql"
MIGRATION_DIR="${SQL_DIR}/migration"
PKGS_DIR="${SQL_DIR}/pkgs"
JAVA_DIR="${SQL_DIR}/java"
JAR_DIR="/tmp/oracle_jars"

log_info "Installing custom schema: $WORKSPACE_SCHEMA"
log_info "  Target PDB: $ORACLE_PDB"
log_info "  Migration dir: $MIGRATION_DIR"

################################################################################
# Java JAR dependencies
# maxmind-db bytecode vs the DB JVM:
#   19c JVM = Java 8; 21c/23ai JVM = Java 11; 26ai JVM = Java 17+
#   maxmind-db 2.1.0 = Java 8 bytecode (loads everywhere)
#   maxmind-db 4.0.2/4.2.0 = Java 17 bytecode (ONLY the 26ai JVM can invoke it;
#   loadjava accepts them on older JVMs but the class fails at invocation —
#   latent runtime bug, fixed here by matching bytecode to the JVM)
################################################################################
# Two pins, matching bytecode to the DB JVM (loadjava accepts anything, the
# class only fails at invocation — so this must be right):
#   19c (JVM 8)          -> 2.1.0 (Java 8 bytecode)
#   21c/23ai/26ai (11+)  -> 3.2.0 (Java 11 bytecode, 2025-05; runs on 17+ too —
#                           the 4.x line is Java 17 bytecode with breaking API
#                           changes, bought nothing we need: dbs stay <2GB and
#                           come from MaxMind, so the 4.x decoder hardening
#                           is not worth a third pin)
ORACLE_VERSION="${ORACLE_VERSION:-}"
if [[ "$ORACLE_VERSION" == "19c" ]]; then
    MAXMIND_DB_VERSION="2.1.0"
    log_info "Oracle 19c (JVM 8) — maxmind-db $MAXMIND_DB_VERSION"
else
    MAXMIND_DB_VERSION="3.2.0"
    log_info "Oracle ${ORACLE_VERSION:-unknown} (JVM 11+) — maxmind-db $MAXMIND_DB_VERSION"
fi

JAR_FILES=(
    "https://repo1.maven.org/maven2/org/bouncycastle/bcprov-jdk15to18/1.86/bcprov-jdk15to18-1.86.jar"
    "https://repo1.maven.org/maven2/org/bouncycastle/bcutil-jdk15to18/1.86/bcutil-jdk15to18-1.86.jar"
    "https://repo1.maven.org/maven2/org/bouncycastle/bcpkix-jdk15to18/1.86/bcpkix-jdk15to18-1.86.jar"
    "https://repo1.maven.org/maven2/org/bouncycastle/bcmail-jdk15to18/1.86/bcmail-jdk15to18-1.86.jar"
    "https://repo1.maven.org/maven2/org/bouncycastle/bcpg-jdk15to18/1.86/bcpg-jdk15to18-1.86.jar"
    "https://repo1.maven.org/maven2/org/bouncycastle/bctls-jdk15to18/1.86/bctls-jdk15to18-1.86.jar"
    "https://repo1.maven.org/maven2/org/cryptacular/cryptacular/1.3.0/cryptacular-1.3.0.jar"
    "https://repo1.maven.org/maven2/org/passay/passay/2.0.0/passay-2.0.0.jar"
    "https://repo1.maven.org/maven2/com/maxmind/db/maxmind-db/${MAXMIND_DB_VERSION}/maxmind-db-${MAXMIND_DB_VERSION}.jar"
    "https://repo1.maven.org/maven2/com/sonofab1rd/univocity-parsers/2.10.2/univocity-parsers-2.10.2.jar"
    "https://repo1.maven.org/maven2/com/blueconic/browscap-java/1.5.1/browscap-java-1.5.1.jar"
    "https://repo1.maven.org/maven2/org/slf4j/slf4j-api/2.0.20/slf4j-api-2.0.20.jar"
    "https://repo1.maven.org/maven2/org/slf4j/slf4j-nop/2.0.20/slf4j-nop-2.0.20.jar"
    "https://repo1.maven.org/maven2/com/password4j/password4j/1.8.4/password4j-1.8.4.jar"
)

################################################################################
# Security: Escape passwords for Oracle SQL
################################################################################
escape_oracle_password() {
    local password="$1"
    printf '%s' "${password//\'/\'\'}"
}

ESCAPED_WORKSPACE_PASSWORD=$(escape_oracle_password "$WORKSPACE_PASSWORD")
ESCAPED_LIB_PASSWORD=$(escape_oracle_password "$LIB_PASSWORD")
ESCAPED_LIB_LOG_PASSWORD=$(escape_oracle_password "$LIB_LOG_PASSWORD")
ESCAPED_DEV_PASSWORD=$(escape_oracle_password "$DEV_PASSWORD")

################################################################################
# Download JAR dependencies
################################################################################
download_jars() {
    log_info "Downloading JAR dependencies..."
    mkdir -p "$JAR_DIR"

    local jar_count=0
    for jar_url in "${JAR_FILES[@]}"; do
        local jar_name=$(basename "$jar_url")
        local jar_path="${JAR_DIR}/${jar_name}"

        if [[ -f "$jar_path" ]]; then
            log_info "Already exists: $jar_name"
            jar_count=$((jar_count + 1))
            continue
        fi

        log_info "Downloading: $jar_name"
        if curl -fL --connect-timeout 30 --max-time 120 -o "$jar_path" "$jar_url" 2>/dev/null; then
            log_success "Downloaded: $jar_name"
            jar_count=$((jar_count + 1))
        else
            log_warn "Failed to download: $jar_name"
        fi
    done

    log_success "Downloaded $jar_count JAR files"
}

################################################################################
# Load JAR files into Oracle
################################################################################
load_jars() {
    log_info "Loading JAR files into $WORKSPACE_SCHEMA schema..."

    if [[ ! -d "$JAR_DIR" ]] || [[ -z "$(ls -A $JAR_DIR/*.jar 2>/dev/null)" ]]; then
        log_warn "No JAR files found"
        return 0
    fi

    # Find loadjava
    local loadjava_cmd=""
    if command -v loadjava &> /dev/null; then
        loadjava_cmd="loadjava"
    elif [[ -f "$ORACLE_HOME/bin/loadjava" ]]; then
        loadjava_cmd="$ORACLE_HOME/bin/loadjava"
    fi

    if [[ -z "$loadjava_cmd" ]]; then
        log_warn "loadjava not found, skipping JAR loading"
        return 0
    fi

    # Use localhost - listener should bind to 0.0.0.0 and LOCAL_LISTENER should be set
    local connect_string="${WORKSPACE_SCHEMA}/${WORKSPACE_PASSWORD}@//localhost:1521/${ORACLE_PDB}"

    for jar_url in "${JAR_FILES[@]}"; do
        local jar_name=$(basename "$jar_url")
        local jar_file="${JAR_DIR}/${jar_name}"

        if [[ -f "$jar_file" ]]; then
            log_info "Loading: $jar_name"
            "$loadjava_cmd" -v -thin -user "$connect_string" "$jar_file" 2>&1 | tail -5 || true
        fi
    done

    log_success "JAR files loaded"
}

################################################################################
# Load Java source files
################################################################################
load_java_sources() {
    log_info "Loading Java source files..."

    if [[ ! -d "$JAVA_DIR" ]]; then
        log_warn "Java directory not found"
        return 0
    fi

    local loadjava_cmd=""
    if command -v loadjava &> /dev/null; then
        loadjava_cmd="loadjava"
    elif [[ -f "$ORACLE_HOME/bin/loadjava" ]]; then
        loadjava_cmd="$ORACLE_HOME/bin/loadjava"
    fi

    # Use localhost - listener should bind to 0.0.0.0 and LOCAL_LISTENER should be set
    local connect_string="${WORKSPACE_SCHEMA}/${WORKSPACE_PASSWORD}@//localhost:1521/${ORACLE_PDB}"

    for java_file in "$JAVA_DIR"/*.java; do
        if [[ -f "$java_file" ]]; then
            local filename=$(basename "$java_file")
            log_info "Loading: $filename"

            if [[ -n "$loadjava_cmd" ]]; then
                "$loadjava_cmd" -v -thin -user "$connect_string" "$java_file" 2>&1 | tail -5 || true
            fi
        fi
    done

    log_success "Java sources loaded"
}

################################################################################
# Migration manifest helpers — track which .sql files already ran so re-deploys
# don't re-execute everything (idempotency was per-migration before, brittle).
################################################################################

# Bootstrap the manifest table once. Idempotent. Pre-LIB-schema-creation safe:
# the table lives in SYS until LIB exists, then we move it.
bootstrap_migrations_table() {
    local boot_sql="/tmp/_lib_migrations_bootstrap_$$.sql"
    cat > "$boot_sql" <<'EOSQL'
WHENEVER SQLERROR EXIT FAILURE
SET ECHO OFF
ALTER SESSION SET CONTAINER = FREEPDB1;
DECLARE
  l_cnt NUMBER;
BEGIN
  -- Try LIB first (preferred home — same schema as the rest of the infra);
  -- create in SYS as fallback when LIB doesn't exist yet (first-ever deploy
  -- before 01_create_lib_schema.sql runs). The runner will move it to LIB
  -- once that schema appears.
  SELECT COUNT(*) INTO l_cnt FROM dba_users WHERE username = 'LIB';
  IF l_cnt > 0 THEN
    SELECT COUNT(*) INTO l_cnt FROM dba_tables WHERE owner='LIB' AND table_name='LIB_MIGRATIONS';
    IF l_cnt = 0 THEN
      EXECUTE IMMEDIATE q'[CREATE TABLE LIB.lib_migrations (
        name           VARCHAR2(200) PRIMARY KEY,
        applied_at     TIMESTAMP     DEFAULT SYSTIMESTAMP NOT NULL,
        duration_ms    NUMBER,
        applied_by     VARCHAR2(100) DEFAULT SYS_CONTEXT('USERENV','SESSION_USER') NOT NULL,
        checksum       VARCHAR2(64))]';
    END IF;
  ELSE
    SELECT COUNT(*) INTO l_cnt FROM dba_tables WHERE owner='SYS' AND table_name='LIB_MIGRATIONS_BOOTSTRAP';
    IF l_cnt = 0 THEN
      EXECUTE IMMEDIATE q'[CREATE TABLE SYS.lib_migrations_bootstrap (
        name VARCHAR2(200) PRIMARY KEY,
        applied_at TIMESTAMP DEFAULT SYSTIMESTAMP)]';
    END IF;
  END IF;
END;
/
EXIT;
EOSQL
    chown oracle:oinstall "$boot_sql" 2>/dev/null || true
    su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$boot_sql" >/dev/null 2>&1 || true
    rm -f "$boot_sql"
}

# After LIB exists, create LIB.lib_migrations (if missing), copy any
# bootstrap rows from SYS, drop the temp SYS table. Idempotent.
finalize_migrations_table() {
    local sql="/tmp/_lib_migrations_finalize_$$.sql"
    cat > "$sql" <<'EOSQL'
WHENEVER SQLERROR CONTINUE
SET ECHO OFF
ALTER SESSION SET CONTAINER = FREEPDB1;
DECLARE
  l_lib NUMBER; l_boot NUMBER;
BEGIN
  -- 1. Make sure LIB.lib_migrations exists (bootstrap_migrations_table
  -- couldn't create it on the first run because LIB didn't exist yet).
  SELECT COUNT(*) INTO l_lib FROM dba_users WHERE username='LIB';
  IF l_lib = 0 THEN RETURN; END IF;
  SELECT COUNT(*) INTO l_lib FROM dba_tables WHERE owner='LIB' AND table_name='LIB_MIGRATIONS';
  IF l_lib = 0 THEN
    EXECUTE IMMEDIATE q'[CREATE TABLE LIB.lib_migrations (
      name           VARCHAR2(200) PRIMARY KEY,
      applied_at     TIMESTAMP     DEFAULT SYSTIMESTAMP NOT NULL,
      duration_ms    NUMBER,
      applied_by     VARCHAR2(100) DEFAULT SYS_CONTEXT('USERENV','SESSION_USER') NOT NULL,
      checksum       VARCHAR2(64))]';
  END IF;

  -- 2. Move bootstrap rows over and drop the temp SYS table.
  SELECT COUNT(*) INTO l_boot FROM dba_tables WHERE owner='SYS' AND table_name='LIB_MIGRATIONS_BOOTSTRAP';
  IF l_boot > 0 THEN
    EXECUTE IMMEDIATE q'[INSERT INTO LIB.lib_migrations (name, applied_at)
      SELECT name, applied_at FROM SYS.lib_migrations_bootstrap b
      WHERE NOT EXISTS (SELECT 1 FROM LIB.lib_migrations m WHERE m.name = b.name)]';
    EXECUTE IMMEDIATE 'DROP TABLE SYS.lib_migrations_bootstrap';
  END IF;
END;
/
EXIT;
EOSQL
    chown oracle:oinstall "$sql" 2>/dev/null || true
    su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$sql" >/dev/null 2>&1 || true
    rm -f "$sql"
}

# Returns 0 if migration with $1 name has already been applied, else 1.
migration_already_applied() {
    local name="$1"
    local q="/tmp/_check_mig_$$.sql"
    cat > "$q" <<EOSQL
WHENEVER SQLERROR EXIT 2
SET HEADING OFF FEEDBACK OFF PAGESIZE 0 ECHO OFF
ALTER SESSION SET CONTAINER = FREEPDB1;
DECLARE
  l NUMBER := 0;
BEGIN
  BEGIN SELECT 1 INTO l FROM LIB.lib_migrations WHERE name = '${name}'; EXCEPTION WHEN NO_DATA_FOUND THEN l := 0; END;
  IF l = 0 THEN
    BEGIN SELECT 1 INTO l FROM SYS.lib_migrations_bootstrap WHERE name = '${name}'; EXCEPTION WHEN NO_DATA_FOUND THEN l := 0; END;
  END IF;
  IF l = 1 THEN DBMS_OUTPUT.PUT_LINE('YES'); ELSE DBMS_OUTPUT.PUT_LINE('NO'); END IF;
END;
/
EXIT;
EOSQL
    chown oracle:oinstall "$q" 2>/dev/null || true
    local result
    result=$(su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$q" 2>/dev/null | tr -d '[:space:]')
    rm -f "$q"
    [[ "$result" == "YES" ]]
}

# Record a successful migration in the manifest. Tolerates LIB-not-yet-existing
# by writing into the SYS bootstrap table.
record_migration() {
    local name="$1"
    local duration_ms="${2:-0}"
    local sql="/tmp/_record_mig_$$.sql"
    cat > "$sql" <<EOSQL
WHENEVER SQLERROR CONTINUE
SET ECHO OFF
ALTER SESSION SET CONTAINER = FREEPDB1;
DECLARE
  l NUMBER;
BEGIN
  SELECT COUNT(*) INTO l FROM dba_tables WHERE owner='LIB' AND table_name='LIB_MIGRATIONS';
  IF l > 0 THEN
    INSERT INTO LIB.lib_migrations (name, duration_ms) VALUES ('${name}', ${duration_ms});
  ELSE
    INSERT INTO SYS.lib_migrations_bootstrap (name) VALUES ('${name}');
  END IF;
  COMMIT;
END;
/
EXIT;
EOSQL
    chown oracle:oinstall "$sql" 2>/dev/null || true
    su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$sql" >/dev/null 2>&1 || true
    rm -f "$sql"
}

################################################################################
# Run migration scripts
################################################################################
run_migrations() {
    log_info "Running migration scripts..."

    if [[ ! -d "$MIGRATION_DIR" ]]; then
        log_error "Migration directory not found: $MIGRATION_DIR"
        return 1
    fi

    bootstrap_migrations_table

    # Create secure temp directory
    local SECURE_TEMP_DIR=$(mktemp -d -t schema-install-XXXXXX)
    chmod 750 "$SECURE_TEMP_DIR"
    chown oracle:oinstall "$SECURE_TEMP_DIR"

    local migration_count=0
    local migration_skipped=0

    for sql_file in $(ls "$MIGRATION_DIR"/*.sql 2>/dev/null | sort -V); do
        if [[ -f "$sql_file" ]]; then
            local filename=$(basename "$sql_file")

            # Skip obsolete files and post-package migrations (90+).
            # 90+ files run after packages are installed (see run_post_package_migrations).
            if [[ "$filename" == _obsolete* ]] || [[ "$filename" =~ ^9[0-9] ]]; then
                continue
            fi

            if migration_already_applied "$filename"; then
                log_info "SKIP (already applied): $filename"
                migration_skipped=$((migration_skipped + 1))
                continue
            fi

            log_info "Running: $filename"

            # Create wrapper with substitution variables
            # Escape & characters in passwords for Oracle DEFINE (& -> \& with SET ESCAPE ON)
            local ORACLE_ESCAPED_LIB_PASSWORD="${ESCAPED_LIB_PASSWORD//&/\\&}"
            local ORACLE_ESCAPED_LIB_LOG_PASSWORD="${ESCAPED_LIB_LOG_PASSWORD//&/\\&}"
            local ORACLE_ESCAPED_WORKSPACE_PASSWORD="${ESCAPED_WORKSPACE_PASSWORD//&/\\&}"

            cat > "$SECURE_TEMP_DIR/migration_wrapper.sql" << EOSQL
-- Enable escape character for & in DEFINE values
SET ESCAPE ON
SET VERIFY OFF

-- Define substitution variables
DEFINE lib_password = '${ORACLE_ESCAPED_LIB_PASSWORD}'
DEFINE lib_log_password = '${ORACLE_ESCAPED_LIB_LOG_PASSWORD}'
DEFINE workspace_password = '${ORACLE_ESCAPED_WORKSPACE_PASSWORD}'
DEFINE workspace_schema = '${WORKSPACE_SCHEMA}'
DEFINE container_name = '${ORACLE_PDB}'

SET FEEDBACK ON
SET SERVEROUTPUT ON SIZE UNLIMITED
-- IMPORTANT: exit on first SQL error so the bash script knows the migration
-- failed. The previous "WHENEVER SQLERROR CONTINUE" silently swallowed every
-- sqlplus error (e.g. ORA-00922 from unquoted CREATE USER), reported success
-- to terraform, and left the LIB / LIB_LOG users uncreated.
WHENEVER SQLERROR EXIT FAILURE
WHENEVER OSERROR EXIT FAILURE

-- Switch to PDB
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

@${sql_file}

COMMIT;
EXIT;
EOSQL

            chmod 600 "$SECURE_TEMP_DIR/migration_wrapper.sql"
            chown oracle:oinstall "$SECURE_TEMP_DIR/migration_wrapper.sql"

            # Run as SYSDBA. Capture full stderr+stdout (no `tail` truncation)
            # so the failing SQL line and ORA-#### code make it to the deploy
            # job log. The script's `set -e` at the top will then halt the
            # whole install if a migration fails, instead of pretending it
            # all worked.
            local _start_ms=$(($(date +%s%N) / 1000000))
            if ! su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$SECURE_TEMP_DIR/migration_wrapper.sql" 2>&1; then
                log_error "Migration $filename failed — see sqlplus output above for the ORA-#### error"
                rm -rf "$SECURE_TEMP_DIR"
                return 1
            fi
            local _dur_ms=$(($(date +%s%N) / 1000000 - _start_ms))

            record_migration "$filename" "$_dur_ms"
            migration_count=$((migration_count + 1))

            # If this migration just created the LIB schema, fold any
            # bootstrap rows from SYS into LIB.lib_migrations.
            if [[ "$filename" == "01_create_lib_schema.sql" ]]; then
                finalize_migrations_table
            fi
        fi
    done

    # Cleanup temp directory
    rm -rf "$SECURE_TEMP_DIR"

    log_success "Processed $migration_count migration scripts ($migration_skipped already applied, skipped)"
}

################################################################################
# Install PL/SQL packages
################################################################################
install_packages() {
    log_info "Installing PL/SQL packages..."

    if [[ ! -d "$PKGS_DIR" ]]; then
        log_warn "Packages directory not found"
        return 0
    fi

    local SECURE_TEMP_DIR=$(mktemp -d -t pkg-install-XXXXXX)
    chmod 750 "$SECURE_TEMP_DIR"
    chown oracle:oinstall "$SECURE_TEMP_DIR"

    local pkg_count=0

    # Install package specifications first
    log_info "Installing package specifications..."
    for pks_file in "$PKGS_DIR"/*.pks; do
        if [[ -f "$pks_file" ]]; then
            local filename=$(basename "$pks_file")
            log_info "  $filename"

            cat > "$SECURE_TEMP_DIR/pkg_wrapper.sql" << EOSQL
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};
ALTER SESSION SET CURRENT_SCHEMA = ${WORKSPACE_SCHEMA};
SET SERVEROUTPUT ON SIZE UNLIMITED
-- DEFINE OFF: package source files contain literal '&' (e.g. URL fragments
-- in doc comments like "secret=...&issuer=..."); without this sqlplus would
-- prompt "Enter value for issuer:" on stdin and hang the whole install.
SET DEFINE OFF
WHENEVER SQLERROR CONTINUE

@${pks_file}

COMMIT;
EXIT;
EOSQL

            chmod 600 "$SECURE_TEMP_DIR/pkg_wrapper.sql"
            chown oracle:oinstall "$SECURE_TEMP_DIR/pkg_wrapper.sql"

            su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$SECURE_TEMP_DIR/pkg_wrapper.sql" 2>&1 | tail -10 || true
            pkg_count=$((pkg_count + 1))
        fi
    done

    # Install package bodies
    log_info "Installing package bodies..."
    for pkb_file in "$PKGS_DIR"/*.pkb; do
        if [[ -f "$pkb_file" ]]; then
            local filename=$(basename "$pkb_file")
            log_info "  $filename"

            cat > "$SECURE_TEMP_DIR/pkg_wrapper.sql" << EOSQL
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};
ALTER SESSION SET CURRENT_SCHEMA = ${WORKSPACE_SCHEMA};
SET SERVEROUTPUT ON SIZE UNLIMITED
-- DEFINE OFF: package source files contain literal '&' (e.g. URL fragments
-- in doc comments like "secret=...&issuer=..."); without this sqlplus would
-- prompt "Enter value for issuer:" on stdin and hang the whole install.
SET DEFINE OFF
WHENEVER SQLERROR CONTINUE

@${pkb_file}

COMMIT;
EXIT;
EOSQL

            chmod 600 "$SECURE_TEMP_DIR/pkg_wrapper.sql"
            chown oracle:oinstall "$SECURE_TEMP_DIR/pkg_wrapper.sql"

            su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$SECURE_TEMP_DIR/pkg_wrapper.sql" 2>&1 | tail -10 || true
        fi
    done

    # Cleanup temp directory
    rm -rf "$SECURE_TEMP_DIR"

    log_success "Installed $pkg_count packages"
}

################################################################################
# Post-package migrations (90+)
# These run AFTER packages are installed — e.g. granting EXECUTE on packages
# that must already exist.
################################################################################
run_post_package_migrations() {
    local MIGRATION_DIR="$SCRIPT_DIR/sql/migration"
    if [[ ! -d "$MIGRATION_DIR" ]]; then
        return 0
    fi

    local post_files=()
    for sql_file in $(ls "$MIGRATION_DIR"/*.sql 2>/dev/null | sort -V); do
        local filename=$(basename "$sql_file")
        if [[ "$filename" =~ ^9[0-9] ]]; then
            post_files+=("$sql_file")
        fi
    done

    if [[ ${#post_files[@]} -eq 0 ]]; then
        log_info "No post-package migrations found"
        return 0
    fi

    log_info "Running ${#post_files[@]} post-package migration(s)..."

    local SECURE_TEMP_DIR=$(mktemp -d -t schema-post-XXXXXX)
    chmod 750 "$SECURE_TEMP_DIR"
    chown oracle:oinstall "$SECURE_TEMP_DIR"

    for sql_file in "${post_files[@]}"; do
        local filename=$(basename "$sql_file")

        if migration_already_applied "$filename"; then
            log_info "SKIP (already applied): $filename"
            continue
        fi

        log_info "Running: $filename"

        local ORACLE_ESCAPED_LIB_PASSWORD="${ESCAPED_LIB_PASSWORD//&/\\&}"
        local ORACLE_ESCAPED_LIB_LOG_PASSWORD="${ESCAPED_LIB_LOG_PASSWORD//&/\\&}"
        local ORACLE_ESCAPED_WORKSPACE_PASSWORD="${ESCAPED_WORKSPACE_PASSWORD//&/\\&}"

        cat > "$SECURE_TEMP_DIR/migration_wrapper.sql" << EOSQL
SET ESCAPE ON
DEFINE lib_password = '${ORACLE_ESCAPED_LIB_PASSWORD}'
DEFINE lib_log_password = '${ORACLE_ESCAPED_LIB_LOG_PASSWORD}'
DEFINE workspace_password = '${ORACLE_ESCAPED_WORKSPACE_PASSWORD}'
DEFINE workspace_schema = '${WORKSPACE_SCHEMA}'
DEFINE container_name = '${ORACLE_PDB}'

SET FEEDBACK ON
SET SERVEROUTPUT ON SIZE UNLIMITED
WHENEVER SQLERROR EXIT FAILURE
WHENEVER OSERROR EXIT FAILURE

ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

@${sql_file}

COMMIT;
EXIT;
EOSQL

        chmod 600 "$SECURE_TEMP_DIR/migration_wrapper.sql"
        chown oracle:oinstall "$SECURE_TEMP_DIR/migration_wrapper.sql"

        local _start_ms=$(($(date +%s%N) / 1000000))
        if ! su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$SECURE_TEMP_DIR/migration_wrapper.sql" 2>&1; then
            log_error "Post-package migration $filename failed"
            rm -rf "$SECURE_TEMP_DIR"
            return 1
        fi
        local _dur_ms=$(($(date +%s%N) / 1000000 - _start_ms))
        record_migration "$filename" "$_dur_ms"
    done

    rm -rf "$SECURE_TEMP_DIR"
    log_success "Post-package migrations complete"
}

################################################################################
# Compile invalid objects
################################################################################
compile_objects() {
    log_info "Compiling schema objects..."

    local SECURE_TEMP_DIR=$(mktemp -d -t compile-XXXXXX)
    chmod 750 "$SECURE_TEMP_DIR"
    chown oracle:oinstall "$SECURE_TEMP_DIR"

    cat > "$SECURE_TEMP_DIR/compile.sql" << EOSQL
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};
SET SERVEROUTPUT ON SIZE UNLIMITED

BEGIN
    DBMS_OUTPUT.PUT_LINE('Compiling schema: ${WORKSPACE_SCHEMA}');
    DBMS_UTILITY.COMPILE_SCHEMA(schema => '${WORKSPACE_SCHEMA}', compile_all => FALSE);
    DBMS_OUTPUT.PUT_LINE('Compilation completed');
END;
/

-- Show invalid objects
SELECT object_type, object_name, status
FROM dba_objects
WHERE owner = '${WORKSPACE_SCHEMA}'
AND status = 'INVALID'
AND object_type NOT LIKE 'JAVA%'
ORDER BY object_type, object_name;

EXIT;
EOSQL

    chmod 600 "$SECURE_TEMP_DIR/compile.sql"
    chown oracle:oinstall "$SECURE_TEMP_DIR/compile.sql"

    su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$SECURE_TEMP_DIR/compile.sql" 2>&1

    # Cleanup temp directory
    rm -rf "$SECURE_TEMP_DIR"

    log_success "Schema compilation complete"
}

################################################################################
# Create developer user in workspace
################################################################################
create_dev_user() {
    if [[ -z "$DEV_USERNAME" ]] || [[ -z "$DEV_PASSWORD" ]]; then
        log_info "No developer user specified, skipping"
        return 0
    fi

    log_info "Creating developer user: $DEV_USERNAME in workspace $WORKSPACE_SCHEMA"

    local SECURE_TEMP_DIR=$(mktemp -d -t dev-user-XXXXXX)
    chmod 750 "$SECURE_TEMP_DIR"
    chown oracle:oinstall "$SECURE_TEMP_DIR"

    local DEV_USERNAME_UPPER=$(echo "$DEV_USERNAME" | tr '[:lower:]' '[:upper:]')

    cat > "$SECURE_TEMP_DIR/create_dev_user.sql" << EOSQL
-- /nolog + CONNECT inside the script: keeps the password out of argv so
-- it never shows up in 'ps aux'. The script lives in a 0600 dir owned
-- by oracle:oinstall and is rm'd at the end of the function.
WHENEVER SQLERROR EXIT FAILURE
SET ECHO OFF
CONNECT ${WORKSPACE_SCHEMA}/"${ESCAPED_WORKSPACE_PASSWORD}"@${ORACLE_PDB}
SET SERVEROUTPUT ON SIZE UNLIMITED

DECLARE
    v_workspace_id NUMBER;
BEGIN
    -- Get workspace ID
    SELECT workspace_id INTO v_workspace_id
    FROM apex_workspaces
    WHERE workspace = '${WORKSPACE_SCHEMA}';

    APEX_UTIL.SET_SECURITY_GROUP_ID(v_workspace_id);

    BEGIN
        APEX_UTIL.CREATE_USER(
            p_user_name                    => '${DEV_USERNAME_UPPER}',
            p_email_address                => '${DEV_EMAIL}',
            p_web_password                 => '${ESCAPED_DEV_PASSWORD}',
            p_developer_privs              => 'ADMIN:CREATE:DATA_LOADER:EDIT:HELP:MONITOR:SQL',
            p_default_schema               => '${WORKSPACE_SCHEMA}',
            p_change_password_on_first_use => 'N',
            p_account_locked               => 'N'
        );
        DBMS_OUTPUT.PUT_LINE('Created developer user: ${DEV_USERNAME_UPPER}');
    EXCEPTION
        WHEN OTHERS THEN
            -- User already exists: APEX raises -20001, Oracle raises -1 (unique constraint)
            IF SQLCODE IN (-20001, -1) THEN
                APEX_UTIL.RESET_PASSWORD(
                    p_user_name    => '${DEV_USERNAME_UPPER}',
                    p_new_password => '${ESCAPED_DEV_PASSWORD}'
                );
                DBMS_OUTPUT.PUT_LINE('User already exists — reset password for: ${DEV_USERNAME_UPPER}');
            ELSE
                DBMS_OUTPUT.PUT_LINE('Error: ' || SQLERRM);
            END IF;
    END;

    COMMIT;
END;
/

EXIT;
EOSQL

    chmod 600 "$SECURE_TEMP_DIR/create_dev_user.sql"
    chown oracle:oinstall "$SECURE_TEMP_DIR/create_dev_user.sql"

    # APEX 22+ enforces workspace-schema isolation: APEX_UTIL.CREATE_USER
    # raises ORA-20987 ("Workspace ... has no privileges to parse as
    # schema SYS") when invoked as SYSDBA. We connect as the workspace
    # schema instead — but via /nolog + CONNECT inside the script, so
    # the password never appears in argv (where 'ps aux' would catch it).
    su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s -L /nolog @$SECURE_TEMP_DIR/create_dev_user.sql" 2>&1

    # Cleanup temp directory
    rm -rf "$SECURE_TEMP_DIR"

    log_success "Developer user created"
}

################################################################################
# Main
################################################################################
main() {
    echo ""
    echo "=============================================="
    echo " Custom Schema Installation"
    echo "=============================================="
    echo "  Workspace Schema: ${WORKSPACE_SCHEMA}"
    echo "  Target PDB:       ${ORACLE_PDB}"
    echo "=============================================="
    echo ""

    local step=1
    local total_steps=7

    # Step 1: Download JAR dependencies
    log_info "[$step/$total_steps] Downloading JAR dependencies..."
    download_jars
    step=$((step + 1))

    # Step 2: Run migrations (creates schemas, tables, grants)
    log_info "[$step/$total_steps] Running migrations..."
    run_migrations
    step=$((step + 1))

    # Step 3: Load JAR files
    log_info "[$step/$total_steps] Loading JAR files..."
    load_jars
    step=$((step + 1))

    # Step 4: Load Java sources
    log_info "[$step/$total_steps] Loading Java sources..."
    load_java_sources
    step=$((step + 1))

    # Step 5: Install PL/SQL packages
    log_info "[$step/$total_steps] Installing PL/SQL packages..."
    install_packages
    step=$((step + 1))

    # Step 6: Post-package migrations (grants on newly created packages)
    log_info "[$step/$total_steps] Running post-package migrations..."
    run_post_package_migrations
    step=$((step + 1))

    # Step 7: Compile objects
    log_info "[$step/$total_steps] Compiling objects..."
    compile_objects

    # Create developer user (if specified)
    create_dev_user

    echo ""
    echo "=============================================="
    echo " Custom Schema Installation Complete!"
    echo "=============================================="
    echo ""

    log_success "Custom schema installation complete!"
    log_info "  Schemas created: LIB, LIB_LOG, ${WORKSPACE_SCHEMA}"
    [[ -n "$DEV_USERNAME" ]] && log_info "  Developer user: ${DEV_USERNAME}"
}

main "$@"
