#!/bin/bash
# =============================================================================
# Deploy Nexus APEX Apps from Orchestrator Host
# Wrapper around deploy-nexus-apps.sh for orchestrator integration
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ORCHESTRATOR_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PROJECTS_DIR="$(cd "$ORCHESTRATOR_DIR/.." && pwd)"
DEPLOY_SCRIPT="$PROJECTS_DIR/deploy-nexus-apps.sh"

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

log_info() { echo -e "${GREEN}[INFO]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }

# Validate deploy script exists
if [[ ! -f "$DEPLOY_SCRIPT" ]]; then
    log_error "deploy-nexus-apps.sh not found."
    log_error "Expected at: $DEPLOY_SCRIPT"
    log_error "Ensure the nexus project is cloned alongside the orchestrator:"
    log_error "  /projects/  (or your PROJECTS_ROOT)"
    log_error "    ├── homelab-orchestrator/"
    log_error "    └── deploy-nexus-apps.sh"
    exit 1
fi

# Validate app directories exist
for app in nexus-auth-apexlang nexus-ambulance-apexlang nexus-invoicing-apexlang; do
    if [[ ! -d "$PROJECTS_DIR/$app" ]]; then
        log_error "App directory not found: $PROJECTS_DIR/$app"
        exit 1
    fi
done

echo "=================================="
echo "Nexus APEX Apps Deploy"
echo "=================================="
echo ""
echo "This will deploy the three Nexus APEXlang apps:"
echo "  - Auth      (app 102)"
echo "  - Ambulance (app 103)"
echo "  - Invoicing (app 104)"
echo ""
echo "Deploy script: $DEPLOY_SCRIPT"
echo "Options: $@"
echo ""

# Pass through all arguments to the main deploy script
bash "$DEPLOY_SCRIPT" "$@"
