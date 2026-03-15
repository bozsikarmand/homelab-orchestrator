#!/bin/bash
#
# Download APEX Static Files from Oracle
# Downloads the APEX zip and extracts the images directory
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
LOG_FILE="/var/log/copy-apex-images.log"
exec > >(tee -a "$LOG_FILE") 2>&1

# Default values
APEX_VERSION="24.2"
APEX_IMAGES_DEST="/opt/oracle/apex/images"

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --apex-version) APEX_VERSION="$2"; shift 2 ;;
        --dest) APEX_IMAGES_DEST="$2"; shift 2 ;;
        *) log_error "Unknown option: $1"; exit 1 ;;
    esac
done

# Check if already present
if [[ -d "$APEX_IMAGES_DEST" ]] && [[ -n "$(ls -A "$APEX_IMAGES_DEST" 2>/dev/null)" ]]; then
    FILE_COUNT=$(find "$APEX_IMAGES_DEST" -type f | wc -l)
    log_info "APEX images already present at $APEX_IMAGES_DEST ($FILE_COUNT files)"
    exit 0
fi

APEX_ZIP="apex_${APEX_VERSION}.zip"
APEX_URL="https://download.oracle.com/otn_software/apex/$APEX_ZIP"

log_info "Downloading APEX $APEX_VERSION static files"
log_info "  URL: $APEX_URL"
log_info "  Destination: $APEX_IMAGES_DEST"

cd /tmp

# Download APEX zip
if [[ ! -f "$APEX_ZIP" ]] || [[ ! -s "$APEX_ZIP" ]]; then
    rm -f "$APEX_ZIP"
    log_info "Downloading $APEX_ZIP..."
    curl -fSL --retry 3 --retry-delay 5 -o "$APEX_ZIP" "$APEX_URL"
fi

# Validate download
APEX_SIZE=$(stat -c%s "$APEX_ZIP" 2>/dev/null || echo "0")
if [[ "$APEX_SIZE" -lt 1000000 ]]; then
    log_error "Downloaded file is too small (${APEX_SIZE} bytes). Download may have failed."
    rm -f "$APEX_ZIP"
    exit 1
fi
log_info "Downloaded $APEX_ZIP ($(numfmt --to=iec "$APEX_SIZE"))"

# Extract only the images directory
log_info "Extracting APEX images..."
mkdir -p "$(dirname "$APEX_IMAGES_DEST")"
unzip -qo "$APEX_ZIP" "apex/images/*" -d /tmp/apex-extract

# Move images to destination
rm -rf "$APEX_IMAGES_DEST" 2>/dev/null || true
mv /tmp/apex-extract/apex/images "$APEX_IMAGES_DEST"
rm -rf /tmp/apex-extract

# Clean up zip
rm -f "$APEX_ZIP"

# Set permissions for ORDS/Tomcat
log_info "Setting permissions..."
if id tomcat &>/dev/null; then
    chown -R tomcat:tomcat "$APEX_IMAGES_DEST"
fi
chmod -R 755 "$APEX_IMAGES_DEST"

# Verify
FILE_COUNT=$(find "$APEX_IMAGES_DEST" -type f | wc -l)
DEST_SIZE=$(du -sh "$APEX_IMAGES_DEST" | cut -f1)

if [[ $FILE_COUNT -eq 0 ]]; then
    log_error "No files extracted! Destination is empty."
    exit 1
fi

log_success "APEX static files ready!"
log_info "  Files: $FILE_COUNT"
log_info "  Size: $DEST_SIZE"
log_info "  Location: $APEX_IMAGES_DEST"
