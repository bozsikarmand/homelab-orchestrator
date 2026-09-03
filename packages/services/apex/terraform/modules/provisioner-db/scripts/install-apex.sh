#!/bin/bash
#
# Oracle APEX Installation Script
# Installs APEX into an existing Oracle Database
#
set -uo pipefail
# Note: not using -e because SQL operations may return non-zero on warnings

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

# Log file for remote monitoring
LOG_FILE="/var/log/apex-install.log"
exec > >(tee -a "$LOG_FILE") 2>&1

log_info() { echo -e "${BLUE}[INFO]${NC} $(date '+%H:%M:%S') $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $(date '+%H:%M:%S') $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $(date '+%H:%M:%S') $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $(date '+%H:%M:%S') $*" >&2; }

# Default values
APEX_VERSION="24.2"
APEX_TABLESPACE="APEX"
APEX_FILES_TABLESPACE="APEX"
APEX_ADMIN_PASSWORD="${APEX_ADMIN_PASSWORD:-}"
APEX_ADMIN_EMAIL="${APEX_ADMIN_EMAIL:-admin@localhost}"
APEX_PUBLIC_USER_PASSWORD="${APEX_PUBLIC_USER_PASSWORD:-}"
APEX_LISTENER_PASSWORD="${APEX_LISTENER_PASSWORD:-}"
APEX_REST_PUBLIC_USER_PASSWORD="${APEX_REST_PUBLIC_USER_PASSWORD:-}"
APEX_INSTALL_DIR="/opt/oracle/apex"

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --version) APEX_VERSION="$2"; shift 2 ;;
        --tablespace) APEX_TABLESPACE="$2"; shift 2 ;;
        --files-tablespace) APEX_FILES_TABLESPACE="$2"; shift 2 ;;
        --admin-password) APEX_ADMIN_PASSWORD="$2"; shift 2 ;;
        --admin-email) APEX_ADMIN_EMAIL="$2"; shift 2 ;;
        --public-user-password) APEX_PUBLIC_USER_PASSWORD="$2"; shift 2 ;;
        --listener-password) APEX_LISTENER_PASSWORD="$2"; shift 2 ;;
        --rest-public-user-password) APEX_REST_PUBLIC_USER_PASSWORD="$2"; shift 2 ;;
        --install-dir) APEX_INSTALL_DIR="$2"; shift 2 ;;
        *) log_error "Unknown option: $1"; exit 1 ;;
    esac
done

# Validate passwords
if [[ -z "$APEX_ADMIN_PASSWORD" ]]; then
    log_error "APEX admin password is required (--admin-password)"
    exit 1
fi
if [[ -z "$APEX_PUBLIC_USER_PASSWORD" ]]; then
    log_error "APEX_PUBLIC_USER password is required (--public-user-password)"
    exit 1
fi
if [[ -z "$APEX_LISTENER_PASSWORD" ]]; then
    log_error "APEX_LISTENER password is required (--listener-password)"
    exit 1
fi
if [[ -z "$APEX_REST_PUBLIC_USER_PASSWORD" ]]; then
    log_error "APEX_REST_PUBLIC_USER password is required (--rest-public-user-password)"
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

# Get PDB and SID from environment or defaults (needed before APEX check)
ORACLE_PDB="${ORACLE_PDB:-FREEPDB1}"
ORACLE_SID="${ORACLE_SID:-FREE}"

log_info "Installing Oracle APEX $APEX_VERSION"
log_info "  APEX_TABLESPACE: $APEX_TABLESPACE"
log_info "  Install directory: $APEX_INSTALL_DIR"
log_info "  Target PDB: $ORACLE_PDB"

# Check if APEX is already installed in PDB
APEX_INSTALLED=$(su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba << EOF
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};
SELECT COUNT(*) FROM dba_registry WHERE comp_id = 'APEX';
EOF
" 2>/dev/null | grep -E '^[[:space:]]*[0-9]+[[:space:]]*$' | tr -d ' ' | head -1 || echo "0")

if [[ "$APEX_INSTALLED" -gt 0 ]]; then
    CURRENT_VERSION=$(su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba << EOF
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};
SELECT version FROM dba_registry WHERE comp_id = 'APEX';
EOF
" 2>/dev/null | grep -E '^[0-9]+\.' | head -1 || echo "unknown")
    log_success "APEX $CURRENT_VERSION is already installed in PDB ${ORACLE_PDB}"
    log_info "Skipping installation, running post-configuration only..."

    # Skip to post-configuration (password setup, REST config)
    SKIP_APEX_INSTALL=true
else
    SKIP_APEX_INSTALL=false
fi

# Download and extract APEX (skip if already installed)
# Oracle APEX uses underscore format: apex_24.2.zip (not apex_242.zip)
APEX_ZIP="apex_${APEX_VERSION}.zip"
APEX_URL="https://download.oracle.com/otn_software/apex/$APEX_ZIP"

if [[ "$SKIP_APEX_INSTALL" == "false" ]]; then
    log_info "Downloading APEX from $APEX_URL..."
    cd /tmp
    if [[ ! -f "$APEX_ZIP" ]] || [[ ! -s "$APEX_ZIP" ]]; then
        rm -f "$APEX_ZIP"
        # Use wget with better redirect handling
        wget --progress=bar:force -O "$APEX_ZIP" "$APEX_URL" 2>&1 || {
            log_warn "wget failed, trying curl with different options..."
            curl -fSL --retry 3 --retry-delay 5 -o "$APEX_ZIP" "$APEX_URL" || {
                log_error "Failed to download APEX from Oracle."
                log_error "Please download APEX $APEX_VERSION manually from:"
                log_error "  https://www.oracle.com/tools/downloads/apex-downloads/"
                log_error "And place the file at: /tmp/$APEX_ZIP"
                exit 1
            }
        }
    fi

    # Verify download (should be > 100MB for APEX)
    APEX_SIZE=$(stat -c%s "$APEX_ZIP" 2>/dev/null || echo "0")
    if [[ "$APEX_SIZE" -lt 100000000 ]]; then
        log_error "Downloaded file is too small (${APEX_SIZE} bytes). Download may have failed."
        log_error "Expected size: > 100MB for APEX $APEX_VERSION"
        cat "$APEX_ZIP" | head -20  # Show what was downloaded (likely an error page)
        rm -f "$APEX_ZIP"
        exit 1
    fi
    log_info "Downloaded APEX: $(numfmt --to=iec-i --suffix=B $APEX_SIZE)"

    # Extract APEX
    log_info "Extracting APEX..."
    rm -rf "$APEX_INSTALL_DIR"
    mkdir -p "$(dirname $APEX_INSTALL_DIR)"
    unzip -q "$APEX_ZIP" -d "$(dirname $APEX_INSTALL_DIR)"

    # Verify extraction
    if [[ ! -f "$APEX_INSTALL_DIR/apexins.sql" ]]; then
        log_error "APEX extraction failed - apexins.sql not found at $APEX_INSTALL_DIR"
        ls -la "$(dirname $APEX_INSTALL_DIR)"
        exit 1
    fi
    log_success "APEX extracted successfully"

    # Set permissions
    chown -R oracle:oinstall "$APEX_INSTALL_DIR"
    chmod -R 755 "$APEX_INSTALL_DIR"
else
    log_info "Skipping APEX download and extraction (already installed)"
    # Ensure APEX_INSTALL_DIR exists for post-config scripts
    if [[ ! -d "$APEX_INSTALL_DIR" ]]; then
        log_warn "APEX install directory not found, downloading for post-config scripts..."
        cd /tmp
        if [[ ! -f "$APEX_ZIP" ]] || [[ ! -s "$APEX_ZIP" ]]; then
            curl -fSL -o "$APEX_ZIP" "$APEX_URL" 2>&1
        fi
        mkdir -p "$(dirname $APEX_INSTALL_DIR)"
        unzip -q "$APEX_ZIP" -d "$(dirname $APEX_INSTALL_DIR)"
        chown -R oracle:oinstall "$APEX_INSTALL_DIR"
        chmod -R 755 "$APEX_INSTALL_DIR"
    fi
fi

# Create installation SQL script
log_info "Creating APEX installation script..."
cat > /tmp/install_apex.sql << EOSQL
-- APEX Installation Script
SET ECHO OFF
SET VERIFY OFF
SET FEEDBACK OFF
SET SERVEROUTPUT ON SIZE UNLIMITED
WHENEVER SQLERROR CONTINUE

-- Switch to PDB
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

-- Create tablespace if not exists (using explicit datafile path)
DECLARE
    v_count NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM dba_tablespaces WHERE tablespace_name = 'APEX';
    IF v_count = 0 THEN
        EXECUTE IMMEDIATE 'CREATE TABLESPACE APEX DATAFILE ''/opt/oracle/oradata/${ORACLE_SID}/${ORACLE_PDB}/apex01.dbf'' SIZE 100M AUTOEXTEND ON NEXT 100M MAXSIZE UNLIMITED';
        DBMS_OUTPUT.PUT_LINE('Created tablespace APEX');
    ELSE
        DBMS_OUTPUT.PUT_LINE('Tablespace APEX already exists');
    END IF;
END;
/

EXIT;
EOSQL

# Security: Escape passwords for Oracle SQL (escape single quotes by doubling them)
# This prevents SQL injection when passwords contain special characters
escape_oracle_password() {
    local password="$1"
    # Escape single quotes for Oracle SQL strings
    printf '%s' "${password//\'/\'\'}"
}

ESCAPED_APEX_PUBLIC_USER_PASSWORD=$(escape_oracle_password "$APEX_PUBLIC_USER_PASSWORD")
ESCAPED_APEX_LISTENER_PASSWORD=$(escape_oracle_password "$APEX_LISTENER_PASSWORD")
ESCAPED_APEX_REST_PUBLIC_USER_PASSWORD=$(escape_oracle_password "$APEX_REST_PUBLIC_USER_PASSWORD")
ESCAPED_APEX_ADMIN_PASSWORD=$(escape_oracle_password "$APEX_ADMIN_PASSWORD")

# Create the main APEX installation script
# Using apxsilentins.sql for clean output (no source code dump)
# Parameters: tablespace_apex tablespace_files tablespace_temp images
#             password_apex_pub_user password_apex_listener password_apex_rest_pub_user
#             password_internal_admin
cat > /tmp/install_apex_main.sql << EOSQL
-- APEX Main Installation Script (Silent Mode)
SET ECHO OFF
SET VERIFY OFF
SET FEEDBACK OFF
SET SERVEROUTPUT ON SIZE UNLIMITED
WHENEVER SQLERROR CONTINUE

-- Switch to PDB for APEX installation
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

PROMPT ============================================
PROMPT Starting APEX ${APEX_VERSION} installation...
PROMPT Target PDB: ${ORACLE_PDB}
PROMPT This will take 15-30 minutes.
PROMPT ============================================

-- Run APEX SILENT installation (clean output, no source code)
-- apxsilentins.sql tablespace_apex tablespace_files tablespace_temp images
--                  password_apex_pub_user password_apex_listener password_apex_rest_pub_user
--                  password_internal_admin
@${APEX_INSTALL_DIR}/apxsilentins.sql APEX APEX TEMP /i/ ${ESCAPED_APEX_PUBLIC_USER_PASSWORD} ${ESCAPED_APEX_LISTENER_PASSWORD} ${ESCAPED_APEX_REST_PUBLIC_USER_PASSWORD} ${ESCAPED_APEX_ADMIN_PASSWORD}

PROMPT ============================================
PROMPT APEX installation SQL completed.
PROMPT ============================================

EXIT;
EOSQL

# Create post-installation script using secure temp directory
SECURE_TEMP_DIR=$(mktemp -d -t apex-install-XXXXXX)
chmod 700 "$SECURE_TEMP_DIR"
trap 'rm -rf "$SECURE_TEMP_DIR"' EXIT

# Derive APEX schema name from version (24.2 -> APEX_240200)
# Format: APEX_XXYY00 where XX is major, YY is minor (zero-padded to 2 digits)
APEX_MAJOR=$(echo "$APEX_VERSION" | cut -d. -f1)
APEX_MINOR=$(printf "%02d" "$(echo "$APEX_VERSION" | cut -d. -f2)")
APEX_SCHEMA_NAME="APEX_${APEX_MAJOR}${APEX_MINOR}00"
log_info "APEX schema name: $APEX_SCHEMA_NAME"

# Create post-installation script
# Note: apxsilentins.sql already sets up users/passwords, but we still need:
# - apex_rest_config.sql for REST services
# - SMTP configuration
cat > "$SECURE_TEMP_DIR/install_apex_post.sql" << EOSQL
-- APEX Post-Installation Script
SET ECHO OFF
SET VERIFY OFF
SET FEEDBACK OFF
SET SERVEROUTPUT ON SIZE UNLIMITED
WHENEVER SQLERROR CONTINUE

-- Switch to PDB
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

PROMPT ============================================
PROMPT Running APEX post-installation configuration...
PROMPT ============================================

-- Ensure APEX_PUBLIC_USER is unlocked (apxsilentins should have done this)
PROMPT Unlocking APEX_PUBLIC_USER...
ALTER USER APEX_PUBLIC_USER ACCOUNT UNLOCK;

-- RESTful Services users are already configured by apxsilentins.sql
-- Just ensure they are unlocked
PROMPT Unlocking APEX_LISTENER...
ALTER USER APEX_LISTENER ACCOUNT UNLOCK;
PROMPT Unlocking APEX_REST_PUBLIC_USER...
ALTER USER APEX_REST_PUBLIC_USER ACCOUNT UNLOCK;

-- Configure APEX instance settings
PROMPT Configuring APEX instance settings...
BEGIN
    APEX_INSTANCE_ADMIN.SET_PARAMETER(
        p_parameter => 'SMTP_HOST_ADDRESS',
        p_value => 'localhost'
    );
    APEX_INSTANCE_ADMIN.SET_PARAMETER(
        p_parameter => 'SMTP_HOST_PORT',
        p_value => '25'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('SMTP settings configured');
END;
/

PROMPT ============================================
PROMPT APEX post-installation completed.
PROMPT ============================================

EXIT;
EOSQL

# Move pre-install scripts to secure temp directory and set permissions
mv /tmp/install_apex.sql "$SECURE_TEMP_DIR/"
mv /tmp/install_apex_main.sql "$SECURE_TEMP_DIR/"
chmod 600 "$SECURE_TEMP_DIR"/*.sql
chown oracle:oinstall "$SECURE_TEMP_DIR"
chown oracle:oinstall "$SECURE_TEMP_DIR"/*.sql

# Run APEX installation in steps (skip if already installed)
if [[ "$SKIP_APEX_INSTALL" == "false" ]]; then
    log_info "Step 1: Creating tablespace in PDB ${ORACLE_PDB}..."
    su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba @$SECURE_TEMP_DIR/install_apex.sql"
    if [[ $? -ne 0 ]]; then
        log_warn "Tablespace creation had issues (may already exist)"
    fi

    log_info "Step 2: Running APEX installation (this may take 15-30 minutes)..."
    log_info "  Installing into PDB: ${ORACLE_PDB}"
    cd "$APEX_INSTALL_DIR"
    su - oracle -c "source /etc/profile.d/oracle.sh && cd $APEX_INSTALL_DIR && sqlplus / as sysdba @$SECURE_TEMP_DIR/install_apex_main.sql" 2>&1 | tee /tmp/apex_install.log
    # Check if APEX was installed by querying the database
    APEX_CHECK=$(su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba << EOF
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};
SELECT COUNT(*) FROM dba_registry WHERE comp_id = 'APEX';
EOF
" 2>/dev/null | grep -E '^[[:space:]]*[0-9]+[[:space:]]*$' | tr -d ' ' | head -1 || echo "0")
    if [[ "$APEX_CHECK" -eq 0 ]]; then
        log_error "APEX installation failed - APEX not found in registry"
        log_error "Check /tmp/apex_install.log for details"
        tail -50 /tmp/apex_install.log
        exit 1
    fi
    log_success "APEX core installation completed"
else
    log_info "Step 1 & 2: Skipped (APEX already installed)"
fi

log_info "Step 3: Post-installation configuration..."
su - oracle -c "source /etc/profile.d/oracle.sh && cd $APEX_INSTALL_DIR && sqlplus / as sysdba @$SECURE_TEMP_DIR/install_apex_post.sql" 2>&1 | tee /tmp/apex_post.log

# Copy APEX images to webserver location
log_info "Setting up APEX static files..."
APEX_IMAGES_DIR="/opt/oracle/apex/images"
if [[ -d "$APEX_INSTALL_DIR/images" ]]; then
    mkdir -p "$APEX_IMAGES_DIR"
    cp -r "$APEX_INSTALL_DIR/images"/* "$APEX_IMAGES_DIR/"
    chown -R oracle:oinstall "$APEX_IMAGES_DIR"
fi

# Clean up handled by trap - secure temp directory will be removed on exit
# Security: Clear sensitive variables from memory
unset APEX_ADMIN_PASSWORD
unset APEX_PUBLIC_USER_PASSWORD
unset APEX_LISTENER_PASSWORD
unset APEX_REST_PUBLIC_USER_PASSWORD
unset ESCAPED_APEX_ADMIN_PASSWORD
unset ESCAPED_APEX_PUBLIC_USER_PASSWORD
unset ESCAPED_APEX_LISTENER_PASSWORD
unset ESCAPED_APEX_REST_PUBLIC_USER_PASSWORD

# Verify installation
log_info "Verifying APEX installation..."
APEX_VERSION_DB=$(su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba << EOF
ALTER SESSION SET CONTAINER = ${ORACLE_PDB};
SELECT version FROM dba_registry WHERE comp_id = 'APEX';
EOF
" 2>/dev/null | grep -E '^[0-9]+\.' | head -1 || echo "unknown")

if [[ "$APEX_VERSION_DB" != "unknown" ]]; then
    log_success "APEX $APEX_VERSION_DB installed successfully!"
else
    log_error "APEX installation verification failed"
    exit 1
fi

log_success "APEX installation complete!"
log_info "  Version: $APEX_VERSION_DB"
log_info "  Admin user: ADMIN"
log_info "  Admin email: $APEX_ADMIN_EMAIL"
log_info "  Images location: $APEX_IMAGES_DIR"
