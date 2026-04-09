#!/bin/bash
#
# Configure Oracle Listener for Remote Connections
# Restricts access to specific client IPs for security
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
LOG_FILE="/var/log/configure-listener.log"
exec > >(tee -a "$LOG_FILE") 2>&1

# Validate IP address format (IPv4 only, with optional /CIDR)
validate_ip() {
    local ip="${1%/*}" # strip CIDR suffix
    if ! [[ "$ip" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]]; then
        log_error "Invalid IP address: $1"
        exit 1
    fi
}

# Default values — bind to localhost for security, override with --bind-address
BIND_ADDRESS="127.0.0.1"
ALLOWED_CLIENT=""
# Comma-separated list of additional client IPs (e.g. "192.168.100.1,10.0.0.5")
# that should also be allowed past VALID_NODE_CHECKING. Used for the gateway
# IP so SSH-tunneled connections from the bastion can reach the listener,
# and for ad-hoc admin source IPs.
EXTRA_CLIENTS=""

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --bind-address) BIND_ADDRESS="$2"; shift 2 ;;
        --allowed-client) ALLOWED_CLIENT="$2"; shift 2 ;;
        --extra-clients) EXTRA_CLIENTS="$2"; shift 2 ;;
        *) log_error "Unknown option: $1"; exit 1 ;;
    esac
done

# Validate all IP inputs
validate_ip "$BIND_ADDRESS"
if [[ -n "$ALLOWED_CLIENT" ]]; then
    validate_ip "$ALLOWED_CLIENT"
fi
if [[ -n "$EXTRA_CLIENTS" ]]; then
    IFS=',' read -ra EXTRA_LIST <<< "$EXTRA_CLIENTS"
    for ip in "${EXTRA_LIST[@]}"; do
        validate_ip "$(echo "$ip" | xargs)"
    done
fi

log_info "Configuring Oracle Listener for remote connections"
log_info "  Bind Address: $BIND_ADDRESS"
log_info "  Allowed Client: ${ALLOWED_CLIENT:-any}"
log_info "  Extra Clients: ${EXTRA_CLIENTS:-none}"

# Source Oracle environment
if [[ -f /etc/profile.d/oracle.sh ]]; then
    source /etc/profile.d/oracle.sh
fi

# Validate Oracle environment
if [[ -z "${ORACLE_HOME:-}" ]]; then
    log_error "ORACLE_HOME is not set. Is Oracle Database installed?"
    exit 1
fi

ORACLE_SID="${ORACLE_SID:-FREE}"

# Create listener.ora with remote access
log_info "Creating listener.ora..."
cat > "$ORACLE_HOME/network/admin/listener.ora" << EOF
# Oracle Listener Configuration
# Configured for remote access from Web VM

LISTENER =
  (DESCRIPTION_LIST =
    (DESCRIPTION =
      (ADDRESS = (PROTOCOL = TCP)(HOST = $BIND_ADDRESS)(PORT = 1521))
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

# Connection rate limiting
CONNECTION_RATE_LISTENER = 10

# Logging
LOGGING_LISTENER = ON
LOG_DIRECTORY_LISTENER = $ORACLE_HOME/network/log
LOG_FILE_LISTENER = listener.log

EOF

# Build the comma-separated invited-node list once for both listener.ora
# and sqlnet.ora — same set of allowed sources, no chance of drift.
INVITED_NODES=""
if [[ -n "$ALLOWED_CLIENT" ]]; then
    DB_VM_IP=$(hostname -I | awk '{print $1}')
    INVITED_NODES="$ALLOWED_CLIENT, $DB_VM_IP, localhost, 127.0.0.1"
    if [[ -n "$EXTRA_CLIENTS" ]]; then
        # Append each extra client, trimming whitespace
        IFS=',' read -ra EXTRA_LIST <<< "$EXTRA_CLIENTS"
        for ip in "${EXTRA_LIST[@]}"; do
            trimmed=$(echo "$ip" | xargs)
            INVITED_NODES="$INVITED_NODES, $trimmed"
        done
    fi
    log_info "Restricting connections to invited nodes: $INVITED_NODES"
    cat >> "$ORACLE_HOME/network/admin/listener.ora" << EOF
# Security: Restrict connections to specific clients
VALID_NODE_CHECKING_REGISTRATION_LISTENER = ON
REGISTRATION_INVITED_NODES_LISTENER = ($INVITED_NODES)
EOF
fi

chown oracle:oinstall "$ORACLE_HOME/network/admin/listener.ora"
chmod 640 "$ORACLE_HOME/network/admin/listener.ora"

# Create sqlnet.ora for additional security
log_info "Creating sqlnet.ora..."
cat > "$ORACLE_HOME/network/admin/sqlnet.ora" << EOF
# Oracle Net Configuration

# Security settings
# Allow OS authentication for sysdba connections (required for "/ as sysdba")
SQLNET.AUTHENTICATION_SERVICES = (NTS, BEQ)
SQLNET.ENCRYPTION_SERVER = REQUESTED
SQLNET.ENCRYPTION_TYPES_SERVER = (AES256, AES192, AES128)
SQLNET.CRYPTO_CHECKSUM_SERVER = REQUESTED
SQLNET.CRYPTO_CHECKSUM_TYPES_SERVER = (SHA256, SHA384, SHA512)

# Connection timeout (seconds)
SQLNET.INBOUND_CONNECT_TIMEOUT = 60
SQLNET.RECV_TIMEOUT = 30
SQLNET.SEND_TIMEOUT = 30

# Expire time for dead connections (minutes)
SQLNET.EXPIRE_TIME = 10

EOF

# Add valid node checking to sqlnet.ora — uses the same INVITED_NODES list
# we built for listener.ora so the two stay in sync.
if [[ -n "$INVITED_NODES" ]]; then
    cat >> "$ORACLE_HOME/network/admin/sqlnet.ora" << EOF
# Restrict incoming connections
TCP.VALIDNODE_CHECKING = YES
TCP.INVITED_NODES = ($INVITED_NODES)
TCP.EXCLUDED_NODES = ()
EOF
fi

chown oracle:oinstall "$ORACLE_HOME/network/admin/sqlnet.ora"
chmod 640 "$ORACLE_HOME/network/admin/sqlnet.ora"

# Create tnsnames.ora for local connections
log_info "Creating tnsnames.ora..."
ORACLE_PDB="${ORACLE_PDB:-FREEPDB1}"
cat > "$ORACLE_HOME/network/admin/tnsnames.ora" << EOF
# Oracle TNS Names Configuration

$ORACLE_SID =
  (DESCRIPTION =
    (ADDRESS = (PROTOCOL = TCP)(HOST = localhost)(PORT = 1521))
    (CONNECT_DATA =
      (SERVER = DEDICATED)
      (SERVICE_NAME = $ORACLE_SID)
    )
  )

$ORACLE_PDB =
  (DESCRIPTION =
    (ADDRESS = (PROTOCOL = TCP)(HOST = localhost)(PORT = 1521))
    (CONNECT_DATA =
      (SERVER = DEDICATED)
      (SERVICE_NAME = $ORACLE_PDB)
    )
  )
EOF

chown oracle:oinstall "$ORACLE_HOME/network/admin/tnsnames.ora"
chmod 640 "$ORACLE_HOME/network/admin/tnsnames.ora"

# Restart listener
log_info "Restarting Oracle Listener..."
su - oracle -c "source /etc/profile.d/oracle.sh && lsnrctl stop" || true
sleep 2
su - oracle -c "source /etc/profile.d/oracle.sh && lsnrctl start"

# Verify listener
log_info "Verifying listener status..."
sleep 3
su - oracle -c "source /etc/profile.d/oracle.sh && lsnrctl status"

# Set LOCAL_LISTENER to ensure dynamic registration works
# Must use the actual bind address (not 0.0.0.0) for PMON to register PDB services
log_info "Setting LOCAL_LISTENER parameter to $BIND_ADDRESS..."
su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba << EOF
ALTER SYSTEM SET LOCAL_LISTENER = '(ADDRESS=(PROTOCOL=TCP)(HOST=$BIND_ADDRESS)(PORT=1521))' SCOPE=BOTH;
ALTER SYSTEM REGISTER;
EOF
"

# Wait for registration
sleep 3

# Register database with listener
log_info "Verifying database registration with listener..."
su - oracle -c "source /etc/profile.d/oracle.sh && lsnrctl status" | grep -E "(Service|Instance)" || true

log_success "Oracle Listener configured for remote connections"
log_info "  Listening on: $BIND_ADDRESS:1521"
[[ -n "$ALLOWED_CLIENT" ]] && log_info "  Restricted to client: $ALLOWED_CLIENT"
