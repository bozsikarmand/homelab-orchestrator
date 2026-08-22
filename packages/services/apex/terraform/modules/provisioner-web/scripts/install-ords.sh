#!/bin/bash
#
# Oracle REST Data Services (ORDS) Installation Script
#
set -uo pipefail
# Note: not using -e because some operations may return non-zero on warnings

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# Load secrets rendered by OpenBao Agent (falls back to env vars during transition)
if [[ -f /opt/install/scripts/load-agent-secrets.sh ]]; then
  # shellcheck source=/dev/null
  source /opt/install/scripts/load-agent-secrets.sh
fi

# Log file for remote monitoring
LOG_FILE="/var/log/ords-install.log"
exec > >(tee -a "$LOG_FILE") 2>&1

log_info() { echo -e "${BLUE}[INFO]${NC} $(date '+%H:%M:%S') $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $(date '+%H:%M:%S') $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $(date '+%H:%M:%S') $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $(date '+%H:%M:%S') $*" >&2; }

# Default values
ORDS_VERSION="26.1.2"
ORDS_CONFIG_DIR="/etc/ords"
ORDS_INSTALL_DIR="/opt/ords"
DB_HOSTNAME="localhost"
DB_PORT="1521"
DB_SERVICE="FREEPDB1"
SYS_PASSWORD="${SYS_PASSWORD:-}"
ORDS_PUBLIC_USER_PASSWORD="${ORDS_PUBLIC_USER_PASSWORD:-}"

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --version) ORDS_VERSION="$2"; shift 2 ;;
        --config-dir) ORDS_CONFIG_DIR="$2"; shift 2 ;;
        --install-dir) ORDS_INSTALL_DIR="$2"; shift 2 ;;
        --db-hostname) DB_HOSTNAME="$2"; shift 2 ;;
        --db-port) DB_PORT="$2"; shift 2 ;;
        --db-service) DB_SERVICE="$2"; shift 2 ;;
        --sys-password) SYS_PASSWORD="$2"; shift 2 ;;
        --public-user-password) ORDS_PUBLIC_USER_PASSWORD="$2"; shift 2 ;;
        *) log_error "Unknown option: $1"; exit 1 ;;
    esac
done

# Validate passwords
if [[ -z "$SYS_PASSWORD" ]]; then
    log_error "SYS password is required (--sys-password)"
    exit 1
fi
if [[ -z "$ORDS_PUBLIC_USER_PASSWORD" ]]; then
    log_error "ORDS_PUBLIC_USER password is required (--public-user-password)"
    exit 1
fi

log_info "Installing Oracle REST Data Services (ORDS) $ORDS_VERSION"
log_info "  Config directory: $ORDS_CONFIG_DIR"
log_info "  Install directory: $ORDS_INSTALL_DIR"
log_info "  Database: $DB_HOSTNAME:$DB_PORT/$DB_SERVICE"

# Check Java
if ! command -v java &> /dev/null; then
    log_info "Installing Java 21..."
    dnf install -y java-21-openjdk java-21-openjdk-devel
fi

JAVA_VERSION=$(java -version 2>&1 | head -1)
log_info "Java version: $JAVA_VERSION"

# Download ORDS
# Oracle provides versioned downloads for specific versions, and "latest" for current release
cd /tmp || exit 1

# Determine download URL based on version
if [[ "$ORDS_VERSION" == "latest" ]]; then
    ORDS_ZIP="ords-latest.zip"
    ORDS_URL="https://download.oracle.com/otn_software/java/ords/ords-latest.zip"
    log_info "Downloading ORDS (latest) from $ORDS_URL..."
else
    # Extract major.minor version for URL (e.g., "25.1" from "25.1.0.123.456")
    ORDS_MAJOR_MINOR=$(echo "$ORDS_VERSION" | cut -d'.' -f1,2)
    ORDS_ZIP="ords-${ORDS_VERSION}.zip"
    # Oracle uses versioned URLs like: ords-25.1.0.123.456.zip
    ORDS_URL="https://download.oracle.com/otn_software/java/ords/ords-${ORDS_VERSION}.zip"
    log_info "Downloading ORDS $ORDS_VERSION from $ORDS_URL..."

    # Try versioned URL first, fall back to latest if not found
    if ! curl -sSf --head "$ORDS_URL" >/dev/null 2>&1; then
        log_warn "Versioned ORDS $ORDS_VERSION not found, trying alternative URL pattern..."
        # Try alternative: ords_<major>.<minor>.zip pattern
        ORDS_URL="https://download.oracle.com/otn_software/java/ords/ords_${ORDS_MAJOR_MINOR}.zip"
        if ! curl -sSf --head "$ORDS_URL" >/dev/null 2>&1; then
            log_warn "Alternative URL not found, falling back to latest..."
            ORDS_ZIP="ords-latest.zip"
            ORDS_URL="https://download.oracle.com/otn_software/java/ords/ords-latest.zip"
        fi
    fi
fi

rm -f "$ORDS_ZIP" ords-latest.zip ords_*.zip 2>/dev/null || true
curl -L --progress-bar -o "$ORDS_ZIP" "$ORDS_URL" || {
    log_error "Failed to download ORDS from $ORDS_URL"
    exit 1
}

# Extract ORDS
log_info "Extracting ORDS..."
rm -rf "$ORDS_INSTALL_DIR"
mkdir -p "$ORDS_INSTALL_DIR"
unzip -q "$ORDS_ZIP" -d "$ORDS_INSTALL_DIR"

# Create ORDS user
if ! id ords &>/dev/null; then
    log_info "Creating ORDS user..."
    useradd -r -m -d /home/ords -s /bin/bash ords
fi

# Create config directory with secure permissions
mkdir -p "$ORDS_CONFIG_DIR"
mkdir -p "$ORDS_CONFIG_DIR/databases/default"
# Security: Set restrictive permissions immediately before writing sensitive data
chmod 700 "$ORDS_CONFIG_DIR"
chmod 700 "$ORDS_CONFIG_DIR/databases"
chmod 700 "$ORDS_CONFIG_DIR/databases/default"

# Set permissions
chown -R ords:ords "$ORDS_INSTALL_DIR"
chown -R ords:ords "$ORDS_CONFIG_DIR"

# Configure ORDS
log_info "Configuring ORDS..."

# Security: Create pool configuration with restrictive permissions
# The password is stored with ! prefix which ORDS will encrypt on first run
touch "$ORDS_CONFIG_DIR/databases/default/pool.xml"
chmod 600 "$ORDS_CONFIG_DIR/databases/default/pool.xml"
chown ords:ords "$ORDS_CONFIG_DIR/databases/default/pool.xml"

cat > "$ORDS_CONFIG_DIR/databases/default/pool.xml" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE properties SYSTEM "http://java.sun.com/dtd/properties.dtd">
<properties>
    <entry key="db.hostname">$DB_HOSTNAME</entry>
    <entry key="db.port">$DB_PORT</entry>
    <entry key="db.servicename">$DB_SERVICE</entry>
    <entry key="db.username">ORDS_PUBLIC_USER</entry>
    <entry key="db.password">!$ORDS_PUBLIC_USER_PASSWORD</entry>
    <entry key="feature.sdw">true</entry>
    <entry key="restEnabledSql.active">true</entry>
    <entry key="security.requestValidationFunction">wwv_flow_epg_include_modules.authorize</entry>
</properties>
EOF

# Create global settings
cat > "$ORDS_CONFIG_DIR/settings.xml" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE properties SYSTEM "http://java.sun.com/dtd/properties.dtd">
<properties>
    <entry key="standalone.http.port">8080</entry>
    <entry key="standalone.static.path">/opt/oracle/apex/images</entry>
    <entry key="standalone.static.context.path">/i</entry>
    <entry key="standalone.doc.root">/opt/ords/docs</entry>
    <entry key="error.pageErrorMarker">&lt;!-- ERROR --&gt;</entry>
    <entry key="misc.pagination.maxRows">1000</entry>
    <entry key="security.verifySSL">true</entry>
</properties>
EOF

# ORDS schema setup is handled by the ORDS install command
# The ORDS_PUBLIC_USER was already created during APEX installation on the DB VM

# Run ORDS install command
log_info "Installing ORDS into database..."
cd "$ORDS_INSTALL_DIR" || exit 1

# Security: Create password file with restricted permissions in secure temp directory
SECURE_TEMP_DIR=$(mktemp -d -t ords-install-XXXXXX)
chmod 700 "$SECURE_TEMP_DIR"
trap 'rm -rf "$SECURE_TEMP_DIR"' EXIT

# Create password file for ORDS install (both passwords on separate lines)
touch "$SECURE_TEMP_DIR/ords_passwords.txt"
chmod 600 "$SECURE_TEMP_DIR/ords_passwords.txt"
cat > "$SECURE_TEMP_DIR/ords_passwords.txt" << PWEOF
$SYS_PASSWORD
$ORDS_PUBLIC_USER_PASSWORD
PWEOF

# Run ORDS installation
# ORDS 25.x expects SYS password first, then ORDS_PUBLIC_USER password
"$ORDS_INSTALL_DIR/bin/ords" --config "$ORDS_CONFIG_DIR" install \
    --admin-user SYS \
    --db-hostname "$DB_HOSTNAME" \
    --db-port "$DB_PORT" \
    --db-servicename "$DB_SERVICE" \
    --feature-sdw true \
    --log-folder /var/log/ords \
    --password-stdin < "$SECURE_TEMP_DIR/ords_passwords.txt" || {
    log_warn "ORDS install returned non-zero exit code, continuing..."
}

# Security: Securely delete password file (overwrite before delete)
shred -u "$SECURE_TEMP_DIR/ords_passwords.txt" 2>/dev/null || rm -f "$SECURE_TEMP_DIR/ords_passwords.txt"

# Create log directory
mkdir -p /var/log/ords
chown -R ords:ords /var/log/ords

# Create systemd service for standalone mode
log_info "Creating ORDS systemd service..."
cat > /etc/systemd/system/ords.service << EOF
[Unit]
Description=Oracle REST Data Services
After=network.target

[Service]
Type=simple
User=ords
Group=ords
Environment="JAVA_HOME=$(dirname $(dirname $(readlink -f $(which java))))"
Environment="ORDS_HOME=$ORDS_INSTALL_DIR"
Environment="ORDS_CONFIG=$ORDS_CONFIG_DIR"
ExecStart=$ORDS_INSTALL_DIR/bin/ords --config $ORDS_CONFIG_DIR serve
ExecStop=/bin/kill -TERM \$MAINPID
Restart=on-failure
RestartSec=10

# Security
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/log/ords $ORDS_CONFIG_DIR

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload

# Set final permissions
chown -R ords:ords "$ORDS_CONFIG_DIR"
chmod 600 "$ORDS_CONFIG_DIR/databases/default/pool.xml"

# Security: Clear sensitive variables from memory
unset SYS_PASSWORD
unset ORDS_PUBLIC_USER_PASSWORD

log_success "ORDS $ORDS_VERSION installation complete!"
log_info "  Config: $ORDS_CONFIG_DIR"
log_info "  Install: $ORDS_INSTALL_DIR"
log_info "  Service: systemctl start ords (standalone mode)"
log_info "  Or deploy to Tomcat using deploy-ords-tomcat.sh"
