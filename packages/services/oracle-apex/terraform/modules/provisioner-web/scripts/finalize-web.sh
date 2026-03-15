#!/bin/bash
#
# Finalize Web VM Installation
#
set -euo pipefail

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
LOG_FILE="/var/log/finalize-web.log"
exec > >(tee -a "$LOG_FILE") 2>&1

# Get VM IP for curl checks (Tomcat may be bound to specific IP)
VM_IP=$(hostname -I | awk '{print $1}')

log_info "Finalizing Web VM installation..."

# Enable and start Tomcat service
log_info "Ensuring Tomcat service is enabled..."
systemctl enable tomcat
systemctl start tomcat || true

# Wait for Tomcat
log_info "Waiting for Tomcat to be ready..."
for i in {1..30}; do
    if curl -s -o /dev/null -w "%{http_code}" http://${VM_IP}:8080/ 2>/dev/null | grep -q "200\|302\|404"; then
        log_success "Tomcat is responding"
        break
    fi
    sleep 5
done

# Check ORDS/APEX
log_info "Checking ORDS/APEX availability..."
HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://${VM_IP}:8080/ords/ 2>/dev/null || echo "000")
if [[ "$HTTP_CODE" =~ ^(200|302|401)$ ]]; then
    log_success "ORDS is responding (HTTP $HTTP_CODE)"
else
    log_warn "ORDS returned HTTP $HTTP_CODE"
fi

HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://${VM_IP}:8080/ords/apex 2>/dev/null || echo "000")
if [[ "$HTTP_CODE" =~ ^(200|302)$ ]]; then
    log_success "APEX is accessible (HTTP $HTTP_CODE)"
else
    log_warn "APEX returned HTTP $HTTP_CODE"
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
rm -rf /tmp/ords*.zip 2>/dev/null || true
rm -rf /tmp/apache-tomcat*.tar.gz 2>/dev/null || true

# Create status script
log_info "Creating status script..."
cat > /usr/local/bin/web-status << 'STATUSEOF'
#!/bin/bash
# Web VM Status

# Get VM IP for endpoint checks
VM_IP=$(hostname -I | awk '{print $1}')

echo "=== Service Status ==="
for svc in tomcat; do
    if systemctl list-unit-files | grep -q "^${svc}"; then
        status=$(systemctl is-active "$svc" 2>/dev/null)
        printf "%-20s %s\n" "$svc:" "$status"
    fi
done

echo ""
echo "=== Endpoint Checks ==="
# APEX
http_code=$(curl -s -o /dev/null -w "%{http_code}" "http://${VM_IP}:8080/ords/apex" 2>/dev/null || echo "000")
printf "%-20s HTTP %s\n" "APEX:" "$http_code"

# ORDS
http_code=$(curl -s -o /dev/null -w "%{http_code}" "http://${VM_IP}:8080/ords/" 2>/dev/null || echo "000")
printf "%-20s HTTP %s\n" "ORDS:" "$http_code"

echo ""
echo "=== Resource Usage ==="
printf "%-20s %s\n" "Memory:" "$(free -h | awk '/^Mem:/ {print $3 "/" $2}')"
printf "%-20s %s\n" "Disk:" "$(df -h / | awk 'NR==2 {print $3 "/" $2 " (" $5 " used)"}')"

echo ""
echo "=== Tomcat Logs (last 10 lines) ==="
tail -n 10 /opt/tomcat/logs/catalina.out 2>/dev/null || echo "No logs available"
STATUSEOF
chmod +x /usr/local/bin/web-status

# Summary
echo ""
echo "============================================================"
log_success "Web VM Installation Complete!"
echo "============================================================"
echo ""
echo "Services:"
echo "  - Tomcat: systemctl status tomcat"
echo ""
echo "URLs (internal):"
echo "  - ORDS: http://$(hostname -I | awk '{print $1}'):8080/ords/"
echo "  - APEX: http://$(hostname -I | awk '{print $1}'):8080/ords/apex"
echo ""
echo "Quick status: web-status"
echo ""
echo "Logs: /opt/tomcat/logs/"
echo ""
echo "============================================================"
