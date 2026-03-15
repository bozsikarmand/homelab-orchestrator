#!/bin/bash
#
# Setup Static Files for Landing Page
# Copies static files to Tomcat ROOT webapp
#
set -euo pipefail

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info() { echo -e "${BLUE}[INFO]${NC} $(date '+%H:%M:%S') $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $(date '+%H:%M:%S') $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $(date '+%H:%M:%S') $*" >&2; }

# Log file
LOG_FILE="/var/log/setup-static-files.log"
exec > >(tee -a "$LOG_FILE") 2>&1

TOMCAT_ROOT="/opt/tomcat/webapps/ROOT"
STATIC_SRC="/opt/install/static"

log_info "Setting up static files for landing page..."

# Create ROOT webapp directory if it doesn't exist
mkdir -p "$TOMCAT_ROOT"

# Copy static files if they were uploaded
if [[ -d "$STATIC_SRC" ]]; then
    log_info "Copying static files from $STATIC_SRC..."
    cp -v "$STATIC_SRC"/* "$TOMCAT_ROOT/" 2>/dev/null || true
else
    log_info "No static files uploaded, creating defaults..."
fi

# Deploy landing page (JSP - server-side rendered)
log_info "Deploying landing page..."
if [[ -f "$STATIC_SRC/index.jsp" ]]; then
    cp "$STATIC_SRC/index.jsp" "$TOMCAT_ROOT/index.jsp"
    rm -f "$TOMCAT_ROOT/index.html"
    log_info "Deployed index.jsp from uploaded files"
else
    log_info "WARNING: index.jsp not found in $STATIC_SRC, landing page skipped"
fi

# Deploy admin page (JSP - server-side rendered, SSH tunnel only)
log_info "Deploying admin page..."
if [[ -f "$STATIC_SRC/admin.jsp" ]]; then
    cp "$STATIC_SRC/admin.jsp" "$TOMCAT_ROOT/admin.jsp"
    log_info "Deployed admin.jsp from uploaded files"
else
    log_info "WARNING: admin.jsp not found in $STATIC_SRC, admin page skipped"
fi

# Deploy blocked.html (always overwrite)
log_info "Deploying blocked.html..."
cat > "$TOMCAT_ROOT/blocked.html" << 'HTMLEOF'
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Access Restricted</title>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, sans-serif;
            background: #1a1a2e;
            color: #fff;
            min-height: 100vh;
            display: flex;
            justify-content: center;
            align-items: center;
            margin: 0;
        }
        .container { text-align: center; padding: 2rem; }
        h1 { color: #e94560; margin-bottom: 1rem; }
    </style>
</head>
<body>
    <div class="container">
        <h1>Access Restricted</h1>
    </div>
</body>
</html>
HTMLEOF

# Set ownership
chown -R tomcat:tomcat "$TOMCAT_ROOT"
chmod -R 755 "$TOMCAT_ROOT"

log_success "Static files setup complete!"
ls -la "$TOMCAT_ROOT/"
