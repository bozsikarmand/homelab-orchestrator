#!/bin/bash
# Load secrets rendered by OpenBao Agent into environment variables.
# This lets APEX install scripts receive passwords without the values ever
# passing through Terraform state or SSH command lines.
#
# Rendered files take precedence over any pre-existing environment variables.
# If a file is missing, an already-exported variable (legacy path) is left
# untouched so the script can still run during transition.

set -euo pipefail

load_secret() {
  local file="$1"
  local var="$2"

  if [[ -s "$file" ]]; then
    # shellcheck disable=SC2163
    export "$var=$(cat "$file")"
  fi
}

load_secret /var/lib/openbao-agent/rendered/oracle-sys-password            ORACLE_PASSWORD
load_secret /var/lib/openbao-agent/rendered/oracle-sys-password            SYS_PASSWORD
load_secret /var/lib/openbao-agent/rendered/apex-admin-password            APEX_ADMIN_PASSWORD
load_secret /var/lib/openbao-agent/rendered/apex-public-user-password      APEX_PUBLIC_USER_PASSWORD
load_secret /var/lib/openbao-agent/rendered/apex-listener-password         APEX_LISTENER_PASSWORD
load_secret /var/lib/openbao-agent/rendered/apex-rest-public-user-password APEX_REST_PUBLIC_USER_PASSWORD
load_secret /var/lib/openbao-agent/rendered/workspace-password             WORKSPACE_PASSWORD
load_secret /var/lib/openbao-agent/rendered/dev-password                   DEV_PASSWORD
load_secret /var/lib/openbao-agent/rendered/lib-password                   LIB_PASSWORD
load_secret /var/lib/openbao-agent/rendered/lib-log-password               LIB_LOG_PASSWORD
load_secret /var/lib/openbao-agent/rendered/nxs-password                   NXS_PASSWORD
load_secret /var/lib/openbao-agent/rendered/nxs-log-password               NXS_LOG_PASSWORD
load_secret /var/lib/openbao-agent/rendered/portfolio-schema-password      PORTFOLIO_SCHEMA_PASSWORD
load_secret /var/lib/openbao-agent/rendered/ords-public-user-password      ORDS_PUBLIC_USER_PASSWORD
