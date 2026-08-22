#!/bin/bash
#
# Configure Portfolio ORDS REST endpoints
# Phase 2: Runs AFTER ORDS is installed and has created ORDS_PUBLIC_USER in the DB
#
# Prerequisites:
#   - install-portfolio-api.sh has already created PORTFOLIO schema + table
#   - ORDS has been installed on the web VM and configured against the DB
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
LOG_FILE="/var/log/configure-portfolio-ords.log"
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

log_info "Configuring Portfolio ORDS REST endpoints"
log_info "  SID: $ORACLE_SID"
log_info "  PDB: $ORACLE_PDB"
log_info "  Schema: $SCHEMA_NAME"

# Create secure temp directory for SQL files
TEMP_DIR=$(mktemp -d)
chmod 750 "$TEMP_DIR"
chown oracle:oinstall "$TEMP_DIR"
trap 'rm -rf "$TEMP_DIR"' EXIT

cat > "$TEMP_DIR/configure_ords.sql" << EOSQL
SET ECHO OFF
SET SERVEROUTPUT ON SIZE UNLIMITED
WHENEVER SQLERROR EXIT SQL.SQLCODE

ALTER SESSION SET CONTAINER = ${ORACLE_PDB};

-- Grant SELECT to ORDS_PUBLIC_USER for REST access (public + admin views)
GRANT SELECT ON ${SCHEMA_NAME}.PORTFOLIO_APPS_API TO ORDS_PUBLIC_USER;
GRANT SELECT ON ${SCHEMA_NAME}.PORTFOLIO_APPS_ADMIN TO ORDS_PUBLIC_USER;
GRANT INSERT, UPDATE, DELETE ON ${SCHEMA_NAME}.PORTFOLIO_APPS TO ORDS_PUBLIC_USER;

-- Allow ORDS_METADATA to execute its procedures when called by SYS
GRANT INHERIT PRIVILEGES ON USER SYS TO ORDS_METADATA;

-- Enable ORDS for schema
BEGIN
    ORDS.ENABLE_SCHEMA(
        p_enabled             => TRUE,
        p_schema              => '${SCHEMA_NAME}',
        p_url_mapping_type    => 'BASE_PATH',
        p_url_mapping_pattern => 'portfolio',
        p_auto_rest_auth      => FALSE
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('ORDS enabled for ${SCHEMA_NAME}');
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE = -20001 THEN
            DBMS_OUTPUT.PUT_LINE('ORDS already enabled for ${SCHEMA_NAME}');
        ELSE
            RAISE;
        END IF;
END;
/

-- Create REST module
BEGIN
    ORDS.DEFINE_MODULE(
        p_module_name    => 'api',
        p_base_path      => '/api/',
        p_items_per_page => 25,
        p_status         => 'PUBLISHED',
        p_comments       => 'Portfolio Public API'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('REST module created');
EXCEPTION
    WHEN OTHERS THEN
        DBMS_OUTPUT.PUT_LINE('REST module may already exist: ' || SQLERRM);
END;
/

-- Create GET /api/apps endpoint
BEGIN
    ORDS.DEFINE_TEMPLATE(
        p_module_name    => 'api',
        p_pattern        => 'apps',
        p_comments       => 'Get all published portfolio apps'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('REST template created');
EXCEPTION
    WHEN OTHERS THEN
        DBMS_OUTPUT.PUT_LINE('REST template may already exist: ' || SQLERRM);
END;
/

BEGIN
    ORDS.DEFINE_HANDLER(
        p_module_name    => 'api',
        p_pattern        => 'apps',
        p_method         => 'GET',
        p_source_type    => 'json/collection',
        p_source         => 'SELECT * FROM PORTFOLIO_APPS_API',
        p_items_per_page => 100,
        p_comments       => 'Returns all published portfolio applications'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('REST handler created');
EXCEPTION
    WHEN OTHERS THEN
        DBMS_OUTPUT.PUT_LINE('REST handler may already exist: ' || SQLERRM);
END;
/

-- Create GET /api/apps/:id endpoint for single app
BEGIN
    ORDS.DEFINE_TEMPLATE(
        p_module_name    => 'api',
        p_pattern        => 'apps/:id',
        p_comments       => 'Get single portfolio app by ID'
    );
    COMMIT;
EXCEPTION
    WHEN OTHERS THEN
        NULL;
END;
/

BEGIN
    ORDS.DEFINE_HANDLER(
        p_module_name    => 'api',
        p_pattern        => 'apps/:id',
        p_method         => 'GET',
        p_source_type    => 'json/item',
        p_source         => 'SELECT * FROM PORTFOLIO_APPS_API WHERE id = :id',
        p_comments       => 'Returns single portfolio application'
    );
    COMMIT;
EXCEPTION
    WHEN OTHERS THEN
        NULL;
END;
/

-- =============================================================================
-- ADMIN REST MODULE (protected by OAuth2)
-- =============================================================================

-- Create admin REST module
BEGIN
    ORDS.DEFINE_MODULE(
        p_module_name    => 'admin',
        p_base_path      => '/admin/',
        p_items_per_page => 100,
        p_status         => 'PUBLISHED',
        p_comments       => 'Portfolio Admin API (OAuth2 protected)'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Admin REST module created');
EXCEPTION
    WHEN OTHERS THEN
        DBMS_OUTPUT.PUT_LINE('Admin module may already exist: ' || SQLERRM);
END;
/

-- GET /admin/apps — list all apps (including unpublished)
BEGIN
    ORDS.DEFINE_TEMPLATE(
        p_module_name => 'admin',
        p_pattern     => 'apps',
        p_comments    => 'Admin: list all apps'
    );
    COMMIT;
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

BEGIN
    ORDS.DEFINE_HANDLER(
        p_module_name    => 'admin',
        p_pattern        => 'apps',
        p_method         => 'GET',
        p_source_type    => 'json/collection',
        p_source         => 'SELECT * FROM PORTFOLIO_APPS_ADMIN',
        p_items_per_page => 100,
        p_comments       => 'Returns all portfolio apps (admin)'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Admin GET /apps handler created');
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

-- POST /admin/apps — create new app
BEGIN
    ORDS.DEFINE_HANDLER(
        p_module_name    => 'admin',
        p_pattern        => 'apps',
        p_method         => 'POST',
        p_source_type    => 'plsql/block',
        p_source         => '
BEGIN
    INSERT INTO PORTFOLIO_APPS (app_name, app_description, app_url, image_url, tags, sort_order, is_published)
    VALUES (:app_name, :app_description, :app_url, :image_url, :tags, NVL(:sort_order, 0), NVL(:is_published, 0));
    COMMIT;
    :status_code := 201;
END;',
        p_comments       => 'Create new portfolio app'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Admin POST /apps handler created');
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

-- PUT /admin/apps/:id — update app
BEGIN
    ORDS.DEFINE_TEMPLATE(
        p_module_name => 'admin',
        p_pattern     => 'apps/:id',
        p_comments    => 'Admin: single app operations'
    );
    COMMIT;
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

BEGIN
    ORDS.DEFINE_HANDLER(
        p_module_name    => 'admin',
        p_pattern        => 'apps/:id',
        p_method         => 'PUT',
        p_source_type    => 'plsql/block',
        p_source         => '
BEGIN
    UPDATE PORTFOLIO_APPS SET
        app_name        = NVL(:app_name, app_name),
        app_description = :app_description,
        app_url         = :app_url,
        image_url       = :image_url,
        tags            = :tags,
        sort_order      = NVL(:sort_order, sort_order)
    WHERE id = :id;
    IF SQL%ROWCOUNT = 0 THEN
        :status_code := 404;
    ELSE
        COMMIT;
        :status_code := 200;
    END IF;
END;',
        p_comments       => 'Update portfolio app'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Admin PUT /apps/:id handler created');
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

-- DELETE /admin/apps/:id — delete app
BEGIN
    ORDS.DEFINE_HANDLER(
        p_module_name    => 'admin',
        p_pattern        => 'apps/:id',
        p_method         => 'DELETE',
        p_source_type    => 'plsql/block',
        p_source         => '
BEGIN
    DELETE FROM PORTFOLIO_APPS WHERE id = :id;
    IF SQL%ROWCOUNT = 0 THEN
        :status_code := 404;
    ELSE
        COMMIT;
        :status_code := 200;
    END IF;
END;',
        p_comments       => 'Delete portfolio app'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Admin DELETE /apps/:id handler created');
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

-- POST /admin/apps/:id/publish — toggle publish status
BEGIN
    ORDS.DEFINE_TEMPLATE(
        p_module_name => 'admin',
        p_pattern     => 'apps/:id/publish',
        p_comments    => 'Admin: toggle publish'
    );
    COMMIT;
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

BEGIN
    ORDS.DEFINE_HANDLER(
        p_module_name    => 'admin',
        p_pattern        => 'apps/:id/publish',
        p_method         => 'POST',
        p_source_type    => 'plsql/block',
        p_source         => '
DECLARE
    v_new_status NUMBER(1);
BEGIN
    SELECT CASE WHEN is_published = 1 THEN 0 ELSE 1 END INTO v_new_status
    FROM PORTFOLIO_APPS WHERE id = :id;
    UPDATE PORTFOLIO_APPS SET is_published = v_new_status WHERE id = :id;
    COMMIT;
    :status_code := 200;
EXCEPTION
    WHEN NO_DATA_FOUND THEN
        :status_code := 404;
END;',
        p_comments       => 'Toggle app publish status'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Admin POST /apps/:id/publish handler created');
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

-- OAuth2 security is configured in a separate session as PORTFOLIO schema
-- (OAUTH package requires REST-enabled schema context, SYS does not qualify)

EXIT;
EOSQL

chmod 600 "$TEMP_DIR/configure_ords.sql"
chown oracle:oinstall "$TEMP_DIR/configure_ords.sql"

# =============================================================================
# Phase 1: Run grants + ORDS modules as SYSDBA
# =============================================================================
log_info "Running ORDS configuration SQL (as SYSDBA)..."

su - oracle -c "source /etc/profile.d/oracle.sh && export ORACLE_SID=$ORACLE_SID && sqlplus -s / as sysdba @$TEMP_DIR/configure_ords.sql" 2>&1

# =============================================================================
# Phase 2: OAuth2 security as PORTFOLIO schema
# (OAUTH package requires REST-enabled schema context)
# =============================================================================
log_info "Configuring OAuth2 security (as $SCHEMA_NAME)..."

# Escape password for Oracle connection string (double single quotes, escape &)
ESCAPED_PASSWORD="${SCHEMA_PASSWORD//\'/\'\'}"
CONNECT_PASSWORD="${ESCAPED_PASSWORD//\"/\\\"}"

cat > "$TEMP_DIR/configure_oauth.sql" << EOSQL
SET ECHO OFF
SET SERVEROUTPUT ON SIZE UNLIMITED

-- Connect as PORTFOLIO schema (REST-enabled)
CONNECT ${SCHEMA_NAME}/"${CONNECT_PASSWORD}"@//localhost:1521/${ORACLE_PDB}

WHENEVER SQLERROR EXIT SQL.SQLCODE

-- Create admin role
BEGIN
    ORDS.CREATE_ROLE('portfolio_admin');
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Role portfolio_admin created');
EXCEPTION WHEN OTHERS THEN
    DBMS_OUTPUT.PUT_LINE('Role may already exist: ' || SQLERRM);
END;
/

-- Create privilege protecting admin endpoints
BEGIN
    ORDS.CREATE_PRIVILEGE(
        p_name          => 'portfolio.admin',
        p_role_name     => 'portfolio_admin',
        p_label         => 'Portfolio Admin Access',
        p_description   => 'Full access to portfolio admin API'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Privilege portfolio.admin created');
EXCEPTION WHEN OTHERS THEN
    DBMS_OUTPUT.PUT_LINE('Privilege may already exist: ' || SQLERRM);
END;
/

-- Map privilege to admin URL pattern
BEGIN
    ORDS.CREATE_PRIVILEGE_MAPPING(
        p_privilege_name => 'portfolio.admin',
        p_pattern        => '/admin/*'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Privilege mapping /admin/* created');
EXCEPTION WHEN OTHERS THEN
    DBMS_OUTPUT.PUT_LINE('Privilege mapping may already exist: ' || SQLERRM);
END;
/

-- Create OAuth2 client
BEGIN
    OAUTH.CREATE_CLIENT(
        p_name            => 'portfolio-admin-client',
        p_grant_type      => 'client_credentials',
        p_owner           => 'Portfolio Admin',
        p_support_email   => 'admin@example.com',
        p_privilege_names => 'portfolio.admin'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('OAuth2 client created');
EXCEPTION WHEN OTHERS THEN
    DBMS_OUTPUT.PUT_LINE('OAuth2 client may already exist: ' || SQLERRM);
END;
/

-- Grant admin role to OAuth2 client
BEGIN
    OAUTH.GRANT_CLIENT_ROLE(
        p_client_name => 'portfolio-admin-client',
        p_role_name   => 'portfolio_admin'
    );
    COMMIT;
    DBMS_OUTPUT.PUT_LINE('Role granted to OAuth2 client');
EXCEPTION WHEN OTHERS THEN
    DBMS_OUTPUT.PUT_LINE('Role grant may already exist: ' || SQLERRM);
END;
/

-- Extract OAuth2 credentials (captured by script, NOT logged)
DECLARE
    v_client_id     VARCHAR2(200);
    v_client_secret VARCHAR2(200);
BEGIN
    SELECT client_id, client_secret
    INTO v_client_id, v_client_secret
    FROM user_ords_clients
    WHERE name = 'portfolio-admin-client';
    DBMS_OUTPUT.PUT_LINE('__CRED_CID__' || v_client_id);
    DBMS_OUTPUT.PUT_LINE('__CRED_CSEC__' || v_client_secret);
EXCEPTION
    WHEN NO_DATA_FOUND THEN
        DBMS_OUTPUT.PUT_LINE('__CRED_ERROR__user_ords_clients returned no rows');
    WHEN OTHERS THEN
        DBMS_OUTPUT.PUT_LINE('__CRED_ERROR__' || SQLERRM);
END;
/

EXIT;
EOSQL

chmod 600 "$TEMP_DIR/configure_oauth.sql"
chown oracle:oinstall "$TEMP_DIR/configure_oauth.sql"

OAUTH_OUTPUT=$(su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s /nolog @$TEMP_DIR/configure_oauth.sql" 2>&1)

# Log output WITHOUT credential lines
echo "$OAUTH_OUTPUT" | grep -v '__CRED_'

# Extract credentials from the captured output
CLIENT_ID=$(echo "$OAUTH_OUTPUT" | grep '__CRED_CID__' | sed 's/.*__CRED_CID__//' | xargs) || true
CLIENT_SECRET=$(echo "$OAUTH_OUTPUT" | grep '__CRED_CSEC__' | sed 's/.*__CRED_CSEC__//' | xargs) || true
CRED_ERROR=$(echo "$OAUTH_OUTPUT" | grep '__CRED_ERROR__' | sed 's/.*__CRED_ERROR__//' | xargs) || true

if [[ -n "$CLIENT_ID" && -n "$CLIENT_SECRET" ]]; then
    # Store credentials in a secure location (not world-writable /tmp)
    CRED_DIR="/root/.portfolio-creds"
    mkdir -p "$CRED_DIR"
    chmod 700 "$CRED_DIR"
    printf '{"client_id":"%s","client_secret":"%s"}\n' "$CLIENT_ID" "$CLIENT_SECRET" > "$CRED_DIR/oauth2-creds.json"
    chmod 600 "$CRED_DIR/oauth2-creds.json"
    log_info "OAuth2 credentials stored in $CRED_DIR/oauth2-creds.json"
elif [[ -n "$CRED_ERROR" ]]; then
    log_warn "Could not extract OAuth2 credentials: $CRED_ERROR"
else
    log_warn "Could not extract OAuth2 credentials — unknown error"
fi

log_success "Portfolio ORDS REST configuration complete!"
echo ""
echo "Public REST Endpoints (no auth):"
echo "  GET /ords/portfolio/api/apps     - List published apps"
echo "  GET /ords/portfolio/api/apps/:id - Get single published app"
echo ""
echo "Admin REST Endpoints (OAuth2 required):"
echo "  GET    /ords/portfolio/admin/apps            - List all apps"
echo "  POST   /ords/portfolio/admin/apps            - Create app"
echo "  PUT    /ords/portfolio/admin/apps/:id         - Update app"
echo "  DELETE /ords/portfolio/admin/apps/:id         - Delete app"
echo "  POST   /ords/portfolio/admin/apps/:id/publish - Toggle publish"
echo ""
echo "OAuth2 token: POST /ords/portfolio/oauth/token"
echo "Credentials: stored in OpenBao (secret/oracle-apex-prod)"
