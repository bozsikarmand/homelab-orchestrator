#!/bin/bash
#
# Install APEX AI Skills using SQLcl
# For Oracle APEX 26.1+ with APEXlang support
#
set -uo pipefail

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

# Log file for remote monitoring
LOG_FILE="/var/log/apex-ai-skills.log"
exec > >(tee -a "$LOG_FILE") 2>&1

SQLCL_BIN="/opt/oracle/sqlcl/bin/sql"

if [[ ! -x "$SQLCL_BIN" ]]; then
    log_error "SQLcl not found at $SQLCL_BIN"
    exit 1
fi

# Source Oracle environment for JAVA_HOME
if [[ -f /etc/profile.d/oracle.sh ]]; then
    source /etc/profile.d/oracle.sh
fi

# Ensure Java is available for SQLcl
if [[ -n "${ORACLE_HOME:-}" && -d "$ORACLE_HOME/jdk" ]]; then
    export JAVA_HOME="$ORACLE_HOME/jdk"
elif [[ -n "${ORACLE_HOME:-}" ]] && ls -d "$ORACLE_HOME"/jdk-* &>/dev/null; then
    export JAVA_HOME=$(ls -d "$ORACLE_HOME"/jdk-* 2>/dev/null | head -1)
fi
if [[ -n "${JAVA_HOME:-}" ]]; then
    export PATH="$JAVA_HOME/bin:$PATH"
fi

log_info "Installing APEX AI Skills via SQLcl (skills sync)..."

# Run skills sync as oracle user so skills land in oracle's home directory
su - oracle -c "export PATH=/opt/oracle/sqlcl/bin:\$PATH; ${JAVA_HOME:+export JAVA_HOME=\"$JAVA_HOME\"; export PATH=\"\$JAVA_HOME/bin:\$PATH\"; } sql /nolog <<'SKILLEOF'
skills sync
exit
SKILLEOF
" 2>&1

SYNC_RC=$?
if [[ $SYNC_RC -ne 0 ]]; then
    log_warn "SQLcl skills sync exited with code $SYNC_RC (non-fatal — skills may still be partially installed)"
else
    log_success "APEX AI Skills sync completed successfully"
fi

log_info "Check $LOG_FILE for details"
