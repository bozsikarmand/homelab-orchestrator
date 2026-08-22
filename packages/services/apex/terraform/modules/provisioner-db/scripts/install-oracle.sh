#!/bin/bash
#
# Oracle Database Installation Script
# Supports: 19c, 21c, 23ai, 26ai (Free/XE editions)
#
set -uo pipefail
# Note: not using -e because many Oracle commands return non-zero on warnings

# Load secrets rendered by OpenBao Agent (falls back to env vars during transition)
if [[ -f /opt/install/scripts/load-agent-secrets.sh ]]; then
  # shellcheck source=/dev/null
  source /opt/install/scripts/load-agent-secrets.sh
fi

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# Log file for remote monitoring
LOG_FILE="/var/log/oracle-install.log"
exec > >(tee -a "$LOG_FILE") 2>&1

log_info() { echo -e "${BLUE}[INFO]${NC} $(date '+%H:%M:%S') $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $(date '+%H:%M:%S') $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $(date '+%H:%M:%S') $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $(date '+%H:%M:%S') $*" >&2; }

# Default values
ORACLE_VERSION="26ai"
ORACLE_EDITION="free"
ORACLE_SID="FREE"
ORACLE_PDB="FREEPDB1"
ORACLE_CHARSET="AL32UTF8"
ORACLE_PASSWORD="${ORACLE_PASSWORD:-}"
ORACLE_BASE="/opt/oracle"

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --version) ORACLE_VERSION="$2"; shift 2 ;;
        --edition) ORACLE_EDITION="$2"; shift 2 ;;
        --sid) ORACLE_SID="$2"; shift 2 ;;
        --pdb) ORACLE_PDB="$2"; shift 2 ;;
        --charset) ORACLE_CHARSET="$2"; shift 2 ;;
        --password) ORACLE_PASSWORD="$2"; shift 2 ;;
        --base) ORACLE_BASE="$2"; shift 2 ;;
        *) log_error "Unknown option: $1"; exit 1 ;;
    esac
done

# Validate password
if [[ -z "$ORACLE_PASSWORD" ]]; then
    log_error "Oracle password is required (--password)"
    exit 1
fi

# Determine Oracle Home based on version
case "$ORACLE_VERSION" in
    26ai)
        ORACLE_HOME="$ORACLE_BASE/product/26ai/dbhomeFree"
        # RPM URL will be set after OS detection (el8 vs el9)
        RPM_URL=""
        PREINSTALL_PKG="oracle-ai-database-preinstall-26ai"
        CONFIG_CMD="/etc/init.d/oracle-free-26ai"
        SERVICE_NAME="oracle-free-26ai"
        ;;
    23ai)
        ORACLE_HOME="$ORACLE_BASE/product/23ai/dbhomeFree"
        RPM_URL="https://download.oracle.com/otn_software/db-free/oracle-database-free-23ai-1.0-1.el9.x86_64.rpm"
        PREINSTALL_PKG="oracle-database-preinstall-23ai"
        CONFIG_CMD="/etc/init.d/oracle-database-free-23ai"
        SERVICE_NAME="oracle-database-free-23ai"
        ;;
    21c)
        ORACLE_HOME="$ORACLE_BASE/product/21c/dbhomeXE"
        RPM_URL="https://download.oracle.com/otn_software/db-xe/oracle-database-xe-21c-1.0-1.ol8.x86_64.rpm"
        PREINSTALL_PKG="oracle-database-preinstall-21c"
        CONFIG_CMD="/etc/init.d/oracle-xe-21c"
        SERVICE_NAME="oracle-xe-21c"
        ;;
    19c)
        ORACLE_HOME="$ORACLE_BASE/product/19c/dbhome_1"
        RPM_URL=""  # Manual download required
        PREINSTALL_PKG="oracle-database-preinstall-19c"
        CONFIG_CMD=""
        SERVICE_NAME=""
        ;;
    *)
        log_error "Unsupported Oracle version: $ORACLE_VERSION"
        exit 1
        ;;
esac

log_info "Installing Oracle Database $ORACLE_VERSION ($ORACLE_EDITION)"
log_info "  ORACLE_SID: $ORACLE_SID"
log_info "  ORACLE_PDB: $ORACLE_PDB"
log_info "  ORACLE_HOME: $ORACLE_HOME"

# Check if already installed AND configured
if [[ -d "$ORACLE_HOME" ]]; then
    # Check if database is already running
    if [[ -n "$CONFIG_CMD" ]] && $CONFIG_CMD status 2>/dev/null | grep -q "RUNNING"; then
        log_warn "Oracle Database already installed and running"
        log_warn "Skipping installation"
        exit 0
    else
        log_info "Oracle Home exists but database not configured - will continue with configuration"
    fi
fi

# Detect OS
if [[ -f /etc/os-release ]]; then
    source /etc/os-release
    OS_ID="$ID"
    OS_VERSION="${VERSION_ID%%.*}"
else
    log_error "Cannot detect OS"
    exit 1
fi

log_info "Detected OS: $OS_ID $OS_VERSION"

# Set version-specific RPM URL based on OS version (for 26ai)
if [[ "$ORACLE_VERSION" == "26ai" ]]; then
    if [[ "$OS_VERSION" == "9" ]]; then
        RPM_URL="https://download.oracle.com/otn-pub/otn_software/db-free/oracle-ai-database-free-26ai-23.26.0-1.el9.x86_64.rpm"
        log_info "Using EL9 RPM for Oracle Linux 9"
    else
        RPM_URL="https://download.oracle.com/otn-pub/otn_software/db-free/oracle-ai-database-free-26ai-23.26.0-1.el8.x86_64.rpm"
        log_info "Using EL8 RPM for Oracle Linux 8"
    fi
fi

# Install prerequisites
log_info "Installing prerequisites..."

# Add Oracle repository for preinstall packages (Oracle Linux specific)
if [[ "$OS_ID" == "ol" ]] || [[ "$OS_ID" == "oracle" ]]; then
    log_info "Oracle Linux detected, installing preinstall package..."
    dnf install -y "$PREINSTALL_PKG" || log_warn "Preinstall package not available, continuing..."
elif [[ "$OS_ID" == "almalinux" ]] || [[ "$OS_ID" == "rocky" ]]; then
    # Install EPEL for additional dependencies
    dnf install -y epel-release

    # For non-Oracle Linux, we need to manually configure prerequisites
    log_info "Installing Oracle prerequisites manually..."
    dnf install -y \
        bc \
        binutils \
        compat-openssl11 \
        elfutils-libelf \
        fontconfig-devel \
        glibc \
        glibc-devel \
        ksh \
        libaio \
        libaio-devel \
        libX11 \
        libXau \
        libXi \
        libXtst \
        libXrender \
        libXrender-devel \
        libgcc \
        libnsl \
        libstdc++ \
        libstdc++-devel \
        libxcb \
        libibverbs \
        make \
        policycoreutils \
        policycoreutils-python-utils \
        smartmontools \
        sysstat \
        unzip \
        wget
fi

# Create oracle user and groups if not exists
log_info "Creating Oracle user and groups..."
if ! getent group oinstall > /dev/null; then
    groupadd -g 54321 oinstall
fi
if ! getent group dba > /dev/null; then
    groupadd -g 54322 dba
fi
if ! getent group oper > /dev/null; then
    groupadd -g 54323 oper
fi
if ! id oracle > /dev/null 2>&1; then
    useradd -u 54321 -g oinstall -G dba,oper -m -d /home/oracle -s /bin/bash oracle
fi

# Create directories
log_info "Creating Oracle directories..."
mkdir -p "$ORACLE_BASE"
mkdir -p /opt/oracle/oradata
mkdir -p /opt/oracle/oraInventory
chown -R oracle:oinstall "$ORACLE_BASE"
chown -R oracle:oinstall /opt/oracle
chmod -R 775 /opt/oracle

# Configure kernel parameters
log_info "Configuring kernel parameters..."
cat > /etc/sysctl.d/99-oracle.conf << 'EOF'
# Oracle Database kernel parameters
fs.file-max = 6815744
fs.aio-max-nr = 1048576
kernel.shmall = 1073741824
kernel.shmmax = 4398046511104
kernel.shmmni = 4096
kernel.sem = 250 32000 100 128
net.ipv4.ip_local_port_range = 9000 65500
net.core.rmem_default = 262144
net.core.rmem_max = 4194304
net.core.wmem_default = 262144
net.core.wmem_max = 1048576
vm.hugetlb_shm_group = 54322
EOF
sysctl -p /etc/sysctl.d/99-oracle.conf || true

# Configure resource limits
log_info "Configuring resource limits..."
cat > /etc/security/limits.d/99-oracle.conf << 'EOF'
# Oracle Database resource limits
oracle soft nproc 2047
oracle hard nproc 16384
oracle soft nofile 1024
oracle hard nofile 65536
oracle soft stack 10240
oracle hard stack 32768
oracle soft memlock unlimited
oracle hard memlock unlimited
EOF

# Configure hugepages
log_info "Configuring hugepages..."
HUGEPAGES=$(grep -i memtotal /proc/meminfo | awk '{printf "%.0f\n", $2/1024/2*0.6}')
echo "vm.nr_hugepages = $HUGEPAGES" >> /etc/sysctl.d/99-oracle.conf
sysctl -p /etc/sysctl.d/99-oracle.conf || true

# Download and install Oracle Database
log_info "Downloading Oracle Database..."
cd /tmp || exit 1

if [[ -n "$RPM_URL" ]]; then
    # Download RPM
    ORACLE_RPM=$(basename "$RPM_URL")
    if [[ ! -f "$ORACLE_RPM" ]]; then
        curl -L --progress-bar -o "$ORACLE_RPM" "$RPM_URL"
    fi

    # Security: Verify RPM signature using Oracle's GPG key
    log_info "Verifying Oracle RPM signature..."
    # Import Oracle's GPG key if not already imported
    if ! rpm -qa gpg-pubkey* | grep -q "oracle"; then
        rpm --import https://yum.oracle.com/RPM-GPG-KEY-oracle-ol9 2>/dev/null || \
        rpm --import https://yum.oracle.com/RPM-GPG-KEY-oracle-ol8 2>/dev/null || \
        log_warn "Could not import Oracle GPG key, skipping signature verification"
    fi

    # Verify RPM signature
    if rpm -K "./$ORACLE_RPM" 2>/dev/null | grep -q "digests signatures OK"; then
        log_success "RPM signature verified successfully"
    else
        log_warn "RPM signature verification failed or not available - continuing with installation"
        log_warn "For production deployments, ensure you download from official Oracle sources"
    fi

    # Install RPM
    log_info "Installing Oracle Database RPM..."
    dnf install -y "./$ORACLE_RPM"

    # Run root.sh to set proper permissions (required before configure)
    log_info "Running Oracle root.sh script..."
    if [[ -x "$ORACLE_HOME/root.sh" ]]; then
        "$ORACLE_HOME/root.sh" || true
    else
        log_warn "root.sh not found at $ORACLE_HOME/root.sh"
    fi

    # Fix oradism permissions manually (root.sh may fail if oracle_free user doesn't exist)
    # oradism needs to be owned by root with setuid bit for proper memory management
    log_info "Setting oradism permissions..."
    if [[ -f "$ORACLE_HOME/bin/oradism" ]]; then
        chown root:oinstall "$ORACLE_HOME/bin/oradism"
        chmod 4750 "$ORACLE_HOME/bin/oradism"
    fi

    # Configure database
    log_info "Configuring Oracle Database..."

    # Create response file
    cat > /tmp/oracle_config.rsp << EOF
ORACLE_SID=$ORACLE_SID
PDB_NAME=$ORACLE_PDB
LISTENER_PORT=1521
ORACLE_PWD=$ORACLE_PASSWORD
ORACLE_CHARACTERSET=$ORACLE_CHARSET
EOF

    # Run configuration using silent mode
    # Reference: https://oracle-base.com/articles/26/oracle-ai-db-26-free-rpm-installation-on-oracle-linux-9
    if [[ -x "$CONFIG_CMD" ]]; then
        # Create log directories
        mkdir -p /opt/oracle/cfgtoollogs/netca
        mkdir -p /opt/oracle/cfgtoollogs/dbca
        chown -R oracle:oinstall /opt/oracle/cfgtoollogs

        # Step 1: Create listener.ora manually (netca requires AWT/GUI even in silent mode)
        log_info "Creating Oracle Net listener configuration..."
        ADMIN_DIR="$ORACLE_HOME/network/admin"
        mkdir -p "$ADMIN_DIR"
        cat > "$ADMIN_DIR/listener.ora" << LSNR_EOF
LISTENER =
  (DESCRIPTION_LIST =
    (DESCRIPTION =
      (ADDRESS = (PROTOCOL = TCP)(HOST = 0.0.0.0)(PORT = 1521))
      (ADDRESS = (PROTOCOL = IPC)(KEY = EXTPROC1521))
    )
  )

DEFAULT_SERVICE_LISTENER = ${ORACLE_SID}
LSNR_EOF
        cat > "$ADMIN_DIR/sqlnet.ora" << SQLNET_EOF
NAMES.DIRECTORY_PATH = (TNSNAMES, EZCONNECT)
SQLNET_EOF
        chown -R oracle:oinstall "$ADMIN_DIR"
        chmod 644 "$ADMIN_DIR/listener.ora" "$ADMIN_DIR/sqlnet.ora"

        # Start listener
        log_info "Starting Oracle listener..."
        su - oracle -c "export ORACLE_HOME=$ORACLE_HOME; export PATH=\$ORACLE_HOME/bin:\$PATH; lsnrctl start" || true

        # Step 2: Run DBCA directly (bypass the init.d configure script which calls netca)
        log_info "Running Oracle DBCA in silent mode (this may take 10-20 minutes)..."

        # Read configuration values from sysconfig (written by RPM install)
        source "/etc/sysconfig/${SERVICE_NAME}.conf" 2>/dev/null || true
        CHARSET="${ORACLE_CHARACTERSET:-$ORACLE_CHARSET}"
        TEMPLATE="${TEMPLATE_NAME:-${ORACLE_SID}_Database.dbc}"

        # Calculate memory (40% of system memory, between 1GB and 2GB)
        TOTAL_MEM_KB=$(grep MemTotal /proc/meminfo | awk '{print $2}')
        DB_MEM_MB=$(( TOTAL_MEM_KB * 40 / 100 / 1024 ))
        [[ $DB_MEM_MB -lt 1024 ]] && DB_MEM_MB=1024
        [[ $DB_MEM_MB -gt 2048 ]] && DB_MEM_MB=2048

        su - oracle -c "export ORACLE_HOME=$ORACLE_HOME; export PATH=\$ORACLE_HOME/bin:\$PATH; \
            dbca -silent -createDatabase \
            -templateName $TEMPLATE \
            -gdbName $ORACLE_SID \
            -sid $ORACLE_SID \
            -characterSet $CHARSET \
            -createAsContainerDatabase true \
            -numberOfPDBs 1 \
            -pdbName $ORACLE_PDB \
            -J-Doracle.assistants.dbca.validate.DBCredentials=false \
            -ignorePrereqs \
            -J-Doracle.assistants.skipAvailableSharedMemoryCheck=true \
            -skipDatapatch true \
            -totalMemory $DB_MEM_MB \
            -sysPassword '$ORACLE_PASSWORD' \
            -systemPassword '$ORACLE_PASSWORD' \
            -pdbAdminPassword '$ORACLE_PASSWORD'" 2>&1 | tee -a "$LOG_FILE"

        DBCA_EXIT=${PIPESTATUS[0]}
        if [[ $DBCA_EXIT -ne 0 ]]; then
            log_warn "DBCA exited with code $DBCA_EXIT - checking if database was created anyway..."
        fi

        # Wait for any background DBCA processes
        WAIT_COUNT=0
        MAX_WAIT=60  # 60 * 30s = 30 minutes max
        while pgrep -f "dbca.*-silent" > /dev/null 2>&1; do
            WAIT_COUNT=$((WAIT_COUNT + 1))
            if [[ $WAIT_COUNT -ge $MAX_WAIT ]]; then
                log_error "Timeout waiting for DBCA to complete"
                exit 1
            fi
            log_info "DBCA still running... (${WAIT_COUNT}/${MAX_WAIT})"
            sleep 30
        done

        # Start the database if DBCA didn't leave it running
        log_info "Ensuring Oracle Database is running..."
        su - oracle -c "export ORACLE_HOME=$ORACLE_HOME; export ORACLE_SID=$ORACLE_SID; export PATH=\$ORACLE_HOME/bin:\$PATH; \
            sqlplus -s / as sysdba <<SQL
startup
exit
SQL" 2>&1 || true

        # Restart listener so it picks up the new database
        su - oracle -c "export ORACLE_HOME=$ORACLE_HOME; export PATH=\$ORACLE_HOME/bin:\$PATH; lsnrctl stop" 2>/dev/null || true
        sleep 2
        su - oracle -c "export ORACLE_HOME=$ORACLE_HOME; export PATH=\$ORACLE_HOME/bin:\$PATH; lsnrctl start" || true
        sleep 5

        # Verify database is running
        DB_STATUS=$(su - oracle -c "export ORACLE_HOME=$ORACLE_HOME; export ORACLE_SID=$ORACLE_SID; export PATH=\$ORACLE_HOME/bin:\$PATH; \
            sqlplus -s / as sysdba <<< 'SELECT status FROM v\$instance;'" 2>/dev/null || true)
        if echo "$DB_STATUS" | grep -q "OPEN"; then
            log_success "Oracle Database is running and OPEN"
        else
            log_error "Oracle Database configuration failed - database not OPEN"
            echo "$DB_STATUS"
            cat /opt/oracle/cfgtoollogs/dbca/*.log 2>/dev/null | tail -50
            exit 1
        fi
    else
        log_error "Configuration command not found: $CONFIG_CMD"
        exit 1
    fi

    # Security: Securely delete response file containing password
    shred -u /tmp/oracle_config.rsp 2>/dev/null || rm -f /tmp/oracle_config.rsp
    # Clear password from environment
    unset DB_PASSWORD
else
    log_error "Oracle $ORACLE_VERSION requires manual RPM download"
    log_error "Please download the RPM from Oracle and place it in /tmp/"
    exit 1
fi

# Configure environment
log_info "Configuring Oracle environment..."
cat > /etc/profile.d/oracle.sh << EOF
# Oracle Database environment
export ORACLE_BASE=$ORACLE_BASE
export ORACLE_HOME=$ORACLE_HOME
export ORACLE_SID=$ORACLE_SID
export PATH=\$ORACLE_HOME/bin:\$PATH
export LD_LIBRARY_PATH=\$ORACLE_HOME/lib:\${LD_LIBRARY_PATH:-}
export TNS_ADMIN=\$ORACLE_HOME/network/admin
EOF

# Create systemd service
log_info "Creating systemd service..."
cat > /etc/systemd/system/oracle-database.service << EOF
[Unit]
Description=Oracle Database $ORACLE_VERSION
After=network.target

[Service]
Type=forking
User=oracle
Group=oinstall
Environment="ORACLE_BASE=$ORACLE_BASE"
Environment="ORACLE_HOME=$ORACLE_HOME"
Environment="ORACLE_SID=$ORACLE_SID"
Environment="PATH=$ORACLE_HOME/bin:/usr/bin:/bin"
Environment="LD_LIBRARY_PATH=$ORACLE_HOME/lib"

ExecStart=$ORACLE_HOME/bin/dbstart $ORACLE_HOME
ExecStop=$ORACLE_HOME/bin/dbshut $ORACLE_HOME

# Restart on failure
Restart=on-failure
RestartSec=30

[Install]
WantedBy=multi-user.target
EOF

# Enable and start Oracle
systemctl daemon-reload
systemctl enable oracle-database

# Configure listener auto-start
log_info "Configuring listener..."
cat > "$ORACLE_HOME/network/admin/listener.ora" << EOF
LISTENER =
  (DESCRIPTION_LIST =
    (DESCRIPTION =
      (ADDRESS = (PROTOCOL = TCP)(HOST = 0.0.0.0)(PORT = 1521))
      (ADDRESS = (PROTOCOL = IPC)(KEY = EXTPROC1521))
    )
  )

SID_LIST_LISTENER =
  (SID_LIST =
    (SID_DESC =
      (GLOBAL_DBNAME = $ORACLE_SID)
      (ORACLE_HOME = $ORACLE_HOME)
      (SID_NAME = $ORACLE_SID)
    )
  )
EOF

chown oracle:oinstall "$ORACLE_HOME/network/admin/listener.ora"

# Configure oratab
echo "$ORACLE_SID:$ORACLE_HOME:Y" >> /etc/oratab

# Configure firewall
log_info "Configuring firewall..."
if systemctl is-active --quiet firewalld; then
    firewall-cmd --permanent --add-port=1521/tcp
    firewall-cmd --reload
fi

# Verify installation
log_info "Verifying installation..."
su - oracle -c "source /etc/profile.d/oracle.sh && lsnrctl status" || true

# Database should already be running from the configure script
# Just verify it's up and enable systemd service for future reboots
log_info "Enabling Oracle Database systemd service..."
systemctl enable oracle-database || true

# Wait for database to be ready (it should already be OPEN from configure)
log_info "Waiting for database to be ready..."
for i in {1..30}; do
    STATUS=$(su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba <<< 'SELECT status FROM v\$instance;'" 2>/dev/null | grep -E "OPEN|MOUNTED" || true)
    if [[ "$STATUS" == *"OPEN"* ]]; then
        log_success "Oracle Database is ready and OPEN!"
        break
    elif [[ "$STATUS" == *"MOUNTED"* ]]; then
        log_info "Database is MOUNTED, waiting for OPEN..."
    fi
    sleep 10
done

# Verify PDB is open
log_info "Verifying PDB status..."
su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba <<< 'SELECT name, open_mode FROM v\$pdbs;'" || true

# Security: Clear sensitive variables from memory
unset ORACLE_PASSWORD

log_success "Oracle Database $ORACLE_VERSION installation complete!"
log_info "  ORACLE_SID: $ORACLE_SID"
log_info "  ORACLE_PDB: $ORACLE_PDB"
log_info "  ORACLE_HOME: $ORACLE_HOME"
log_info "  Listener Port: 1521"
