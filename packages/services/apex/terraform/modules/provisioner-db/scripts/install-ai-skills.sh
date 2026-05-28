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

# Helper: extract major Java version from `java -version` output
java_major_version() {
    "$1" -version 2>&1 | awk -F '"' '/version/ {
        split($2, a, ".");
        if (a[1] == "1") print a[2]; else print a[1];
    }'
}

# Ensure Java 17+ is available for SQLcl (JGit requires Java 17 / class file version 61)
JAVA_HOME=""
# Helper: resolve OpenJDK 17 path (handles symlinks and versioned dirs)
resolve_openjdk17() {
    local jdk_path
    jdk_path=$(find /usr/lib/jvm -maxdepth 1 -type l -name 'java-17-openjdk' -print -quit 2>/dev/null | xargs -r readlink -f 2>/dev/null)
    if [[ -n "$jdk_path" && -x "$jdk_path/bin/java" ]]; then
        echo "$jdk_path"
        return
    fi
    jdk_path=$(find /usr/lib/jvm -maxdepth 1 -type d -name 'java-17-openjdk*' -print -quit 2>/dev/null)
    if [[ -n "$jdk_path" && -x "$jdk_path/bin/java" ]]; then
        echo "$jdk_path"
        return
    fi
    jdk_path=$(alternatives --display java 2>/dev/null | grep -oP 'link currently points to \K.+' | sed 's|/bin/java||' | head -1)
    if [[ -n "$jdk_path" && -x "$jdk_path/bin/java" ]]; then
        echo "$jdk_path"
        return
    fi
}

JAVA_HOME=$(resolve_openjdk17)
if [[ -n "$JAVA_HOME" ]]; then
    log_info "Using OpenJDK 17: $JAVA_HOME"
elif [[ -n "${ORACLE_HOME:-}" && -d "$ORACLE_HOME/jdk" ]]; then
    ORACLE_JAVA="$ORACLE_HOME/jdk/bin/java"
    if [[ -x "$ORACLE_JAVA" ]] && [[ "$(java_major_version "$ORACLE_JAVA")" -ge 17 ]]; then
        JAVA_HOME="$ORACLE_HOME/jdk"
    fi
elif [[ -n "${ORACLE_HOME:-}" ]]; then
    ORACLE_JAVA=$(ls "$ORACLE_HOME"/jdk-*/bin/java 2>/dev/null | head -1)
    if [[ -n "$ORACLE_JAVA" && -x "$ORACLE_JAVA" ]] && [[ "$(java_major_version "$ORACLE_JAVA")" -ge 17 ]]; then
        JAVA_HOME=$(dirname "$(dirname "$ORACLE_JAVA")")
    fi
fi

if [[ -z "$JAVA_HOME" ]]; then
    log_warn "No Java 17+ found, installing OpenJDK 17..."
    dnf install -y java-17-openjdk
    JAVA_HOME=$(resolve_openjdk17)
    if [[ -z "$JAVA_HOME" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]]; then
        log_error "Failed to locate OpenJDK 17 after installation"
        exit 1
    fi
    log_info "Resolved JAVA_HOME: $JAVA_HOME"
fi

export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"

log_info "Installing APEX AI Skills via SQLcl (skills sync)..."

# Run skills sync as oracle user so skills land in oracle's home directory.
# install-sqlcl.sh already sets JAVA_HOME in oracle's .bashrc, but we also
# pass it explicitly here for robustness (login shell may not source .bashrc).
su - oracle -c "export JAVA_HOME='$JAVA_HOME'; export PATH=\"\$JAVA_HOME/bin:/opt/oracle/sqlcl/bin:\$PATH\"; sql /nolog <<'SKILLEOF'
skills sync
exit
SKILLEOF
" 2>&1

SYNC_RC=$?
if [[ $SYNC_RC -ne 0 ]]; then
    log_error "SQLcl skills sync failed with exit code $SYNC_RC"
    log_info "Check $LOG_FILE for details"
    exit $SYNC_RC
fi

log_success "APEX AI Skills sync completed successfully"
log_info "Check $LOG_FILE for details"
