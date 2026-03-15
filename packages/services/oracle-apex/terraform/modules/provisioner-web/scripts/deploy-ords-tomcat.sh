#!/bin/bash
#
# Deploy ORDS WAR to Apache Tomcat
#
set -uo pipefail
# Note: not using -e because some checks may fail non-fatally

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
LOG_FILE="/var/log/deploy-ords-tomcat.log"
exec > >(tee -a "$LOG_FILE") 2>&1

# Default values
ORDS_CONFIG_DIR="/etc/ords"
ORDS_INSTALL_DIR="/opt/ords"
TOMCAT_HOME="/opt/tomcat"
APEX_IMAGES_DIR="/opt/oracle/apex/images"
APEX_VERSION="24.2"

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --ords-config) ORDS_CONFIG_DIR="$2"; shift 2 ;;
        --ords-install) ORDS_INSTALL_DIR="$2"; shift 2 ;;
        --tomcat-home) TOMCAT_HOME="$2"; shift 2 ;;
        --apex-images) APEX_IMAGES_DIR="$2"; shift 2 ;;
        --apex-version) APEX_VERSION="$2"; shift 2 ;;
        *) log_error "Unknown option: $1"; exit 1 ;;
    esac
done

log_info "Deploying ORDS to Tomcat"
log_info "  ORDS Config: $ORDS_CONFIG_DIR"
log_info "  ORDS Install: $ORDS_INSTALL_DIR"
log_info "  Tomcat Home: $TOMCAT_HOME"
log_info "  APEX Images: $APEX_IMAGES_DIR"

# Validate paths
if [[ ! -d "$ORDS_INSTALL_DIR" ]]; then
    log_error "ORDS installation not found at $ORDS_INSTALL_DIR"
    exit 1
fi

if [[ ! -d "$TOMCAT_HOME" ]]; then
    log_error "Tomcat not found at $TOMCAT_HOME"
    exit 1
fi

# Stop Tomcat if running
if systemctl is-active --quiet tomcat; then
    log_info "Stopping Tomcat..."
    systemctl stop tomcat
fi

# Find ORDS WAR file
ORDS_WAR=$(find "$ORDS_INSTALL_DIR" -name "ords.war" -type f | head -1)
if [[ -z "$ORDS_WAR" ]]; then
    log_error "ORDS WAR file not found in $ORDS_INSTALL_DIR"
    exit 1
fi

log_info "Found ORDS WAR: $ORDS_WAR"

# Deploy ORDS WAR
log_info "Deploying ORDS WAR to Tomcat..."
rm -rf "$TOMCAT_HOME/webapps/ords"
rm -f "$TOMCAT_HOME/webapps/ords.war"
cp "$ORDS_WAR" "$TOMCAT_HOME/webapps/ords.war"

# Set ownership
TOMCAT_USER=$(stat -c '%U' "$TOMCAT_HOME")
chown "$TOMCAT_USER":"$TOMCAT_USER" "$TOMCAT_HOME/webapps/ords.war"

# Check for APEX static files
# These should have been copied from DB VM by copy-apex-images.sh
log_info "Checking for APEX static files..."

if [[ ! -d "$APEX_IMAGES_DIR" ]] || [[ -z "$(ls -A $APEX_IMAGES_DIR 2>/dev/null)" ]]; then
    log_error "APEX images not found at $APEX_IMAGES_DIR"
    log_error "They should have been copied from the DB VM by copy-apex-images.sh"
    log_error "Please check if the DB VM is accessible and APEX is installed"
    exit 1
else
    FILE_COUNT=$(find "$APEX_IMAGES_DIR" -type f | wc -l)
    log_success "APEX static files found at $APEX_IMAGES_DIR ($FILE_COUNT files)"
fi

# Ensure proper permissions on APEX images directory
if [[ -d "$APEX_IMAGES_DIR" ]]; then
    log_info "Setting permissions on APEX static files..."
    chown -R ords:ords "$APEX_IMAGES_DIR" 2>/dev/null || chown -R tomcat:tomcat "$APEX_IMAGES_DIR" 2>/dev/null || true
    chmod -R 755 "$APEX_IMAGES_DIR"
    log_success "APEX static files permissions set"
fi

# Update Tomcat setenv.sh to include ORDS config (ORDS 22.x+ requires config.url)
log_info "Updating Tomcat JVM options..."
if ! grep -q "config.url=" "$TOMCAT_HOME/bin/setenv.sh" 2>/dev/null; then
    cat >> "$TOMCAT_HOME/bin/setenv.sh" << EOF

# ORDS configuration (ORDS 22.x+ requires config.url, not config.dir)
CATALINA_OPTS="\$CATALINA_OPTS -Dconfig.url=$ORDS_CONFIG_DIR"
export CATALINA_OPTS
EOF
fi

# Create ORDS context configuration
log_info "Creating ORDS context configuration..."
mkdir -p "$TOMCAT_HOME/conf/Catalina/localhost"
cat > "$TOMCAT_HOME/conf/Catalina/localhost/ords.xml" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<Context docBase="ords" path="/ords" reloadable="false">
    <Parameter name="config.url" value="$ORDS_CONFIG_DIR" override="false"/>
</Context>
EOF
chown "$TOMCAT_USER":"$TOMCAT_USER" "$TOMCAT_HOME/conf/Catalina/localhost/ords.xml"

# Create /i context for APEX static files (more reliable than webapps/i directory)
log_info "Creating APEX static files context (/i)..."
cat > "$TOMCAT_HOME/conf/Catalina/localhost/i.xml" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<Context docBase="$APEX_IMAGES_DIR" path="/i">
    <Resources className="org.apache.catalina.webresources.StandardRoot">
        <PreResources className="org.apache.catalina.webresources.DirResourceSet"
                      base="$APEX_IMAGES_DIR"
                      webAppMount="/" />
    </Resources>
</Context>
EOF
chown "$TOMCAT_USER":"$TOMCAT_USER" "$TOMCAT_HOME/conf/Catalina/localhost/i.xml"

# Make sure ORDS config is readable by Tomcat
chown -R "$TOMCAT_USER":"$TOMCAT_USER" "$ORDS_CONFIG_DIR"
chmod -R 750 "$ORDS_CONFIG_DIR"

# Disable standalone ORDS service if exists
if systemctl is-enabled --quiet ords 2>/dev/null; then
    log_info "Disabling standalone ORDS service..."
    systemctl disable ords
fi

# Start Tomcat
log_info "Starting Tomcat..."
systemctl start tomcat

# Check if Tomcat actually started
sleep 3
if ! systemctl is-active --quiet tomcat; then
    log_error "Tomcat failed to start!"
    log_info "Checking Tomcat logs..."
    journalctl -u tomcat --no-pager -n 50 || true
    cat "$TOMCAT_HOME/logs/catalina.out" 2>/dev/null | tail -50 || true
fi

# Wait for deployment
log_info "Waiting for ORDS deployment..."
ords_ready=false
for i in {1..30}; do
    HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" --connect-timeout 5 http://$(hostname -I | awk '{print $1}'):8080/ords/ 2>/dev/null)
    if [[ -z "$HTTP_CODE" ]]; then
        HTTP_CODE="000"
    fi
    if [[ "$HTTP_CODE" =~ ^(200|302|401|500)$ ]]; then
        log_success "ORDS deployed successfully!"
        ords_ready=true
        break
    fi
    log_info "Waiting for ORDS... ($i/30) - HTTP: $HTTP_CODE"
    sleep 5
done

if [[ "$ords_ready" != "true" ]]; then
    log_warn "ORDS did not respond within timeout - check Tomcat logs"
fi

# Verify deployment
log_info "Verifying ORDS deployment..."
HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" --connect-timeout 5 http://$(hostname -I | awk '{print $1}'):8080/ords/ 2>/dev/null)
[[ -z "$HTTP_CODE" ]] && HTTP_CODE="000"
if [[ "$HTTP_CODE" =~ ^(200|302|401)$ ]]; then
    log_success "ORDS is responding (HTTP $HTTP_CODE)"
elif [[ "$HTTP_CODE" == "500" ]]; then
    log_warn "ORDS returned HTTP 500 - may need database connection fix"
elif [[ "$HTTP_CODE" == "000" ]]; then
    log_warn "ORDS not responding - Tomcat may still be starting"
    log_info "Tomcat status:"
    systemctl status tomcat --no-pager || true
else
    log_warn "ORDS returned HTTP $HTTP_CODE - check logs"
fi

# Check APEX availability
HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" --connect-timeout 5 http://$(hostname -I | awk '{print $1}'):8080/ords/apex 2>/dev/null)
[[ -z "$HTTP_CODE" ]] && HTTP_CODE="000"
if [[ "$HTTP_CODE" =~ ^(200|302)$ ]]; then
    log_success "APEX is accessible (HTTP $HTTP_CODE)"
else
    log_warn "APEX returned HTTP $HTTP_CODE - may need configuration"
fi

log_success "ORDS deployment to Tomcat complete!"
log_info "  ORDS URL: http://$(hostname -I | awk '{print $1}'):8080/ords/"
log_info "  APEX URL: http://$(hostname -I | awk '{print $1}'):8080/ords/apex"
log_info "  Logs: $TOMCAT_HOME/logs/"
