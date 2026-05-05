#!/bin/bash
#
# Finalize Database VM Installation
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
LOG_FILE="/var/log/finalize-db.log"
exec > >(tee -a "$LOG_FILE") 2>&1

log_info "Finalizing Database VM installation..."

# Enable and start Oracle Database service
# Detect init.d service name dynamically (oracle-free-26ai, oracle-database-free-23ai, etc.)
log_info "Ensuring Oracle Database service is enabled..."
ORACLE_INITD=$(ls /etc/init.d/oracle-*-* 2>/dev/null | head -1)
if [[ -n "$ORACLE_INITD" ]]; then
    ORACLE_SVC_NAME=$(basename "$ORACLE_INITD")
    log_info "Found init.d service: $ORACLE_SVC_NAME"
    "$ORACLE_INITD" status || "$ORACLE_INITD" start || true
    chkconfig "$ORACLE_SVC_NAME" on 2>/dev/null || true
elif systemctl list-unit-files | grep -q oracle-database; then
    systemctl enable oracle-database || true
    systemctl start oracle-database || true
else
    log_warn "No Oracle service found"
fi

# Wait for database
log_info "Waiting for database to be ready..."
for i in {1..30}; do
    if su - oracle -c "source /etc/profile.d/oracle.sh && echo 'SELECT 1 FROM DUAL;' | sqlplus -s / as sysdba" 2>/dev/null | grep -q "1"; then
        log_success "Oracle Database is responding"
        break
    fi
    sleep 10
done

# Verify listener
log_info "Verifying listener..."
su - oracle -c "source /etc/profile.d/oracle.sh && lsnrctl status" || log_warn "Listener status check failed"

# Verify APEX
log_info "Verifying APEX installation..."
APEX_VERSION=$(su - oracle -c "source /etc/profile.d/oracle.sh && echo -e \"ALTER SESSION SET CONTAINER = ${ORACLE_PDB:-FREEPDB1};\nSELECT version FROM dba_registry WHERE comp_id = 'APEX';\" | sqlplus -s / as sysdba" 2>/dev/null | grep -E '^[0-9]+\.' | head -1 || echo "unknown")
if [[ "$APEX_VERSION" != "unknown" ]]; then
    log_success "APEX version: $APEX_VERSION"
else
    log_warn "Could not verify APEX version"
fi

# Security checks
log_info "Running security checks..."

# Check SELinux
SELINUX_STATUS=$(getenforce 2>/dev/null || echo "Disabled")
if [[ "$SELINUX_STATUS" == "Enforcing" ]]; then
    log_success "SELinux is enforcing"
else
    log_warn "SELinux is $SELINUX_STATUS (recommended: Enforcing)"
fi

# Check firewall
if systemctl is-active --quiet firewalld; then
    log_success "Firewall is active"
    firewall-cmd --list-all
else
    log_warn "Firewall is not active"
fi

# Check fail2ban
if systemctl is-active --quiet fail2ban; then
    log_success "fail2ban is active"
else
    log_warn "fail2ban is not active"
fi

# Clean up temporary files
log_info "Cleaning up..."
rm -rf /tmp/oracle-*.rpm 2>/dev/null || true
rm -rf /tmp/apex*.zip 2>/dev/null || true

# Create status script
log_info "Creating status script..."
cat > /usr/local/bin/db-status << 'STATUSEOF'
#!/bin/bash
# Database VM Status

echo "=== Service Status ==="
ORACLE_INITD=$(ls /etc/init.d/oracle-*-* 2>/dev/null | head -1)
if [[ -n "$ORACLE_INITD" ]]; then
    "$ORACLE_INITD" status 2>/dev/null || echo "$(basename "$ORACLE_INITD"): unknown"
elif systemctl list-unit-files | grep -q oracle-database; then
    status=$(systemctl is-active oracle-database 2>/dev/null)
    printf "%-20s %s\n" "oracle-database:" "$status"
fi

echo ""
echo "=== Database Check ==="
source /etc/profile.d/oracle.sh 2>/dev/null
if su - oracle -c "source /etc/profile.d/oracle.sh && echo 'SELECT 1 FROM DUAL;' | sqlplus -s / as sysdba" 2>/dev/null | grep -q "1"; then
    echo "Database: RESPONDING"
else
    echo "Database: NOT RESPONDING"
fi

echo ""
echo "=== Listener Status ==="
su - oracle -c "source /etc/profile.d/oracle.sh && lsnrctl status" 2>/dev/null | grep -E "(Service|Instance)"

echo ""
echo "=== Resource Usage ==="
printf "%-20s %s\n" "Memory:" "$(free -h | awk '/^Mem:/ {print $3 "/" $2}')"
printf "%-20s %s\n" "Disk:" "$(df -h / | awk 'NR==2 {print $3 "/" $2 " (" $5 " used)"}')"
STATUSEOF
chmod +x /usr/local/bin/db-status

# Summary
echo ""
echo "============================================================"
log_success "Database VM Installation Complete!"
echo "============================================================"
echo ""
echo "Services:"
echo "  - Oracle Database: db-status"
echo ""
echo "Connection:"
echo "  - Host: $(hostname -I | awk '{print $1}')"
echo "  - Port: 1521"
echo "  - SID: ${ORACLE_SID:-FREE}"
echo "  - PDB: ${ORACLE_PDB:-FREEPDB1}"
echo ""
echo "Quick status: db-status"
echo ""
echo "============================================================"
