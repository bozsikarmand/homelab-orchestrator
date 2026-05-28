#!/bin/bash
#
# Oracle SQLcl Installation Script
# Installs SQLcl for APEX 26.1+ AI / APEXlang support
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
LOG_FILE="/var/log/sqlcl-install.log"
exec > >(tee -a "$LOG_FILE") 2>&1

SQLCL_INSTALL_DIR="/opt/oracle/sqlcl"
SQLCL_URL="https://download.oracle.com/otn_software/java/sqldeveloper/sqlcl-latest.zip"

# Source Oracle environment
if [[ -f /etc/profile.d/oracle.sh ]]; then
    source /etc/profile.d/oracle.sh
fi

# Check if already installed
if [[ -d "$SQLCL_INSTALL_DIR" ]] && [[ -x "$SQLCL_INSTALL_DIR/bin/sql" ]]; then
    log_info "SQLcl already installed at $SQLCL_INSTALL_DIR"
    exit 0
fi

# Helper: extract major Java version from `java -version` output
java_major_version() {
    "$1" -version 2>&1 | awk -F '"' '/version/ {
        split($2, a, ".");
        if (a[1] == "1") print a[2]; else print a[1];
    }'
}

# Find Java — Oracle Home usually bundles one, otherwise install OpenJDK
# SQLcl + JGit require Java 17+ (class file version 61)
JAVA_HOME=""
if [[ -n "${ORACLE_HOME:-}" && -d "$ORACLE_HOME/jdk" ]]; then
    ORACLE_JAVA="$ORACLE_HOME/jdk/bin/java"
    if [[ -x "$ORACLE_JAVA" ]] && [[ "$(java_major_version "$ORACLE_JAVA")" -ge 17 ]]; then
        JAVA_HOME="$ORACLE_HOME/jdk"
        log_info "Using Java 17+ from Oracle Home: $JAVA_HOME"
    fi
fi

if [[ -z "$JAVA_HOME" ]] && [[ -n "${ORACLE_HOME:-}" ]]; then
    ORACLE_JAVA=$(ls "$ORACLE_HOME"/jdk-*/bin/java 2>/dev/null | head -1)
    if [[ -n "$ORACLE_JAVA" && -x "$ORACLE_JAVA" ]] && [[ "$(java_major_version "$ORACLE_JAVA")" -ge 17 ]]; then
        JAVA_HOME=$(dirname "$(dirname "$ORACLE_JAVA")")
        log_info "Using Java 17+ from Oracle Home: $JAVA_HOME"
    fi
fi

if [[ -z "$JAVA_HOME" ]]; then
    log_warn "No Java 17+ found in Oracle Home, installing OpenJDK 17..."
    dnf install -y java-17-openjdk
    # Resolve actual path: some distros use versioned dir (e.g. java-17-openjdk-17.0.19...)
    JAVA_HOME=$(find /usr/lib/jvm -maxdepth 1 -type l -name 'java-17-openjdk' -print -quit 2>/dev/null | xargs -r readlink -f 2>/dev/null)
    if [[ -z "$JAVA_HOME" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]]; then
        JAVA_HOME=$(find /usr/lib/jvm -maxdepth 1 -type d -name 'java-17-openjdk*' -print -quit 2>/dev/null)
    fi
    if [[ -z "$JAVA_HOME" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]]; then
        # Fallback: ask alternatives where java points
        JAVA_HOME=$(alternatives --display java 2>/dev/null | grep -oP 'link currently points to \K.+' | sed 's|/bin/java||' | head -1)
    fi
    if [[ -z "$JAVA_HOME" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]]; then
        log_error "Failed to locate OpenJDK 17 after installation"
        exit 1
    fi
    log_info "Resolved JAVA_HOME: $JAVA_HOME"
fi
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"

# Verify Java
if ! command -v java &>/dev/null; then
    log_error "Java is not available after setup"
    exit 1
fi
JAVA_VER=$(java -version 2>&1 | head -1)
log_info "Java version: $JAVA_VER"

log_info "Downloading SQLcl from Oracle..."
cd /tmp
rm -f sqlcl-latest.zip
curl -fSL --progress-bar -o sqlcl-latest.zip "$SQLCL_URL" || {
    log_error "Failed to download SQLcl"
    exit 1
}

# Verify download
SQLCL_SIZE=$(stat -c%s sqlcl-latest.zip 2>/dev/null || echo "0")
if [[ "$SQLCL_SIZE" -lt 50000000 ]]; then
    log_error "Downloaded SQLcl archive is too small (${SQLCL_SIZE} bytes)"
    rm -f sqlcl-latest.zip
    exit 1
fi
log_info "Downloaded SQLcl: $(numfmt --to=iec-i --suffix=B "$SQLCL_SIZE")"

log_info "Extracting SQLcl..."
mkdir -p "$(dirname "$SQLCL_INSTALL_DIR")"
rm -rf "$SQLCL_INSTALL_DIR"
unzip -q sqlcl-latest.zip -d "$(dirname "$SQLCL_INSTALL_DIR")"

# The zip usually extracts to sqlcl/; rename if needed
if [[ -d "$(dirname "$SQLCL_INSTALL_DIR")/sqlcl" && ! -d "$SQLCL_INSTALL_DIR" ]]; then
    mv "$(dirname "$SQLCL_INSTALL_DIR")/sqlcl" "$SQLCL_INSTALL_DIR"
fi

if [[ ! -x "$SQLCL_INSTALL_DIR/bin/sql" ]]; then
    log_error "SQLcl extraction failed — sql binary not found at $SQLCL_INSTALL_DIR/bin/sql"
    ls -la "$(dirname "$SQLCL_INSTALL_DIR")"
    exit 1
fi

chown -R oracle:oinstall "$SQLCL_INSTALL_DIR"
chmod -R 755 "$SQLCL_INSTALL_DIR"

# Add to oracle user profile
if ! grep -q "sqlcl/bin" /home/oracle/.bashrc 2>/dev/null; then
    echo 'export PATH=/opt/oracle/sqlcl/bin:$PATH' >> /home/oracle/.bashrc
fi

# Also persist JAVA_HOME for oracle user so SQLcl wrapper finds correct Java
if ! grep -q "JAVA_HOME=" /home/oracle/.bashrc 2>/dev/null; then
    echo "export JAVA_HOME=$JAVA_HOME" >> /home/oracle/.bashrc
    echo 'export PATH=$JAVA_HOME/bin:$PATH' >> /home/oracle/.bashrc
fi

# Verify installation
SQLCL_VER=$(su - oracle -c "export PATH=/opt/oracle/sqlcl/bin:\$PATH; sql -v 2>&1 | head -1" || true)
log_info "SQLcl version: ${SQLCL_VER:-unknown}"

log_success "SQLcl installed at $SQLCL_INSTALL_DIR"
rm -f sqlcl-latest.zip
