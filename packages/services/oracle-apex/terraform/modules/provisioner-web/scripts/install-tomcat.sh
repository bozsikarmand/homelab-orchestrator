#!/bin/bash
#
# Apache Tomcat Installation Script
# Note: ORDS requires Tomcat 9.x (Jakarta EE in Tomcat 10+ is not compatible)
#
set -euo pipefail

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# Log file for remote monitoring
LOG_FILE="/var/log/tomcat-install.log"
exec > >(tee -a "$LOG_FILE") 2>&1

log_info() { echo -e "${BLUE}[INFO]${NC} $(date '+%H:%M:%S') $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $(date '+%H:%M:%S') $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $(date '+%H:%M:%S') $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $(date '+%H:%M:%S') $*" >&2; }

# Default values
TOMCAT_VERSION="9.0.113"
TOMCAT_HOME="/opt/tomcat"
TOMCAT_USER="tomcat"
TOMCAT_HTTP_PORT="8080"
TOMCAT_HTTPS_PORT="8443"
TOMCAT_SHUTDOWN_PORT="8005"
TOMCAT_BIND_ADDRESS="0.0.0.0"

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --version) TOMCAT_VERSION="$2"; shift 2 ;;
        --home) TOMCAT_HOME="$2"; shift 2 ;;
        --user) TOMCAT_USER="$2"; shift 2 ;;
        --http-port) TOMCAT_HTTP_PORT="$2"; shift 2 ;;
        --https-port) TOMCAT_HTTPS_PORT="$2"; shift 2 ;;
        --bind-address) TOMCAT_BIND_ADDRESS="$2"; shift 2 ;;
        *) log_error "Unknown option: $1"; exit 1 ;;
    esac
done

# Extract major version
TOMCAT_MAJOR="${TOMCAT_VERSION%%.*}"

log_info "Installing Apache Tomcat $TOMCAT_VERSION"
log_info "  Home: $TOMCAT_HOME"
log_info "  User: $TOMCAT_USER"
log_info "  HTTP Port: $TOMCAT_HTTP_PORT"
log_info "  Bind Address: $TOMCAT_BIND_ADDRESS"

# Check Java
if ! command -v java &> /dev/null; then
    log_info "Installing Java 21..."
    dnf install -y java-21-openjdk java-21-openjdk-devel
fi

JAVA_HOME=$(dirname $(dirname $(readlink -f $(which java))))
log_info "JAVA_HOME: $JAVA_HOME"

# Create tomcat user
if ! id "$TOMCAT_USER" &>/dev/null; then
    log_info "Creating Tomcat user..."
    useradd -r -m -U -d "$TOMCAT_HOME" -s /bin/false "$TOMCAT_USER"
fi

# Download Tomcat
TOMCAT_ARCHIVE="apache-tomcat-${TOMCAT_VERSION}.tar.gz"
TOMCAT_URL="https://dlcdn.apache.org/tomcat/tomcat-${TOMCAT_MAJOR}/v${TOMCAT_VERSION}/bin/${TOMCAT_ARCHIVE}"
TOMCAT_URL_ARCHIVE="https://archive.apache.org/dist/tomcat/tomcat-${TOMCAT_MAJOR}/v${TOMCAT_VERSION}/bin/${TOMCAT_ARCHIVE}"

log_info "Downloading Tomcat..."
cd /tmp
if [[ ! -f "$TOMCAT_ARCHIVE" ]]; then
    wget --progress=bar:force "$TOMCAT_URL" || wget --progress=bar:force "$TOMCAT_URL_ARCHIVE" || {
        log_error "Failed to download Tomcat"
        exit 1
    }
fi

# Extract Tomcat
log_info "Extracting Tomcat..."
rm -rf "$TOMCAT_HOME"
mkdir -p "$TOMCAT_HOME"
tar xzf "$TOMCAT_ARCHIVE" -C "$TOMCAT_HOME" --strip-components=1

# Set permissions
chown -R "$TOMCAT_USER":"$TOMCAT_USER" "$TOMCAT_HOME"
chmod +x "$TOMCAT_HOME/bin/"*.sh

# Configure server.xml
log_info "Configuring Tomcat..."

# Backup original
cp "$TOMCAT_HOME/conf/server.xml" "$TOMCAT_HOME/conf/server.xml.bak"

# Update server.xml with custom ports and bind address
cat > "$TOMCAT_HOME/conf/server.xml" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<Server port="$TOMCAT_SHUTDOWN_PORT" shutdown="SHUTDOWN">
  <Listener className="org.apache.catalina.startup.VersionLoggerListener" />
  <Listener className="org.apache.catalina.core.AprLifecycleListener" SSLEngine="on" />
  <Listener className="org.apache.catalina.core.JreMemoryLeakPreventionListener" />
  <Listener className="org.apache.catalina.mbeans.GlobalResourcesLifecycleListener" />
  <Listener className="org.apache.catalina.core.ThreadLocalLeakPreventionListener" />

  <GlobalNamingResources>
    <Resource name="UserDatabase" auth="Container"
              type="org.apache.catalina.UserDatabase"
              description="User database that can be updated and saved"
              factory="org.apache.catalina.users.MemoryUserDatabaseFactory"
              pathname="conf/tomcat-users.xml" />
  </GlobalNamingResources>

  <Service name="Catalina">
    <!-- HTTP Connector - bound to specific address for security -->
    <Connector port="$TOMCAT_HTTP_PORT" protocol="HTTP/1.1"
               address="$TOMCAT_BIND_ADDRESS"
               connectionTimeout="20000"
               redirectPort="$TOMCAT_HTTPS_PORT"
               maxThreads="200"
               minSpareThreads="10"
               enableLookups="false"
               acceptCount="100"
               compression="on"
               compressionMinSize="2048"
               compressibleMimeType="text/html,text/xml,text/plain,text/css,text/javascript,application/javascript,application/json" />

    <Engine name="Catalina" defaultHost="localhost">
      <Realm className="org.apache.catalina.realm.LockOutRealm">
        <Realm className="org.apache.catalina.realm.UserDatabaseRealm"
               resourceName="UserDatabase"/>
      </Realm>

      <Host name="localhost" appBase="webapps"
            unpackWARs="true" autoDeploy="true">

        <Valve className="org.apache.catalina.valves.AccessLogValve" directory="logs"
               prefix="localhost_access_log" suffix=".txt"
               pattern="%h %l %u %t &quot;%r&quot; %s %b %D" />

        <!-- Remote IP Valve for reverse proxy -->
        <Valve className="org.apache.catalina.valves.RemoteIpValve"
               remoteIpHeader="X-Forwarded-For"
               protocolHeader="X-Forwarded-Proto"
               protocolHeaderHttpsValue="https" />
      </Host>
    </Engine>
  </Service>
</Server>
EOF

# Configure context.xml for ORDS
cat > "$TOMCAT_HOME/conf/context.xml" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<Context>
    <WatchedResource>WEB-INF/web.xml</WatchedResource>
    <WatchedResource>WEB-INF/tomcat-web.xml</WatchedResource>
    <WatchedResource>${catalina.base}/conf/web.xml</WatchedResource>

    <!-- Disable session persistence -->
    <Manager pathname="" />

    <!-- ORDS configuration directory (ORDS 22.x+ requires config.url) -->
    <Parameter name="config.url" value="/etc/ords" override="false"/>
</Context>
EOF

# Configure setenv.sh for JVM options
cat > "$TOMCAT_HOME/bin/setenv.sh" << 'EOF'
#!/bin/bash
# Tomcat JVM Configuration

# Memory settings (adjust based on available RAM)
CATALINA_OPTS="$CATALINA_OPTS -Xms512m -Xmx2g"

# G1GC garbage collector
CATALINA_OPTS="$CATALINA_OPTS -XX:+UseG1GC"
CATALINA_OPTS="$CATALINA_OPTS -XX:MaxGCPauseMillis=200"

# Metaspace
CATALINA_OPTS="$CATALINA_OPTS -XX:MetaspaceSize=256m"
CATALINA_OPTS="$CATALINA_OPTS -XX:MaxMetaspaceSize=512m"

# ORDS configuration (ORDS 22.x+ requires config.url, not config.dir)
CATALINA_OPTS="$CATALINA_OPTS -Dconfig.url=/etc/ords"
CATALINA_OPTS="$CATALINA_OPTS -Dorg.eclipse.jetty.server.Request.maxFormContentSize=3000000"

# Security
CATALINA_OPTS="$CATALINA_OPTS -Djava.security.egd=file:/dev/./urandom"

# Export
export CATALINA_OPTS
EOF
chmod +x "$TOMCAT_HOME/bin/setenv.sh"

# Remove default webapps (security)
log_info "Removing default webapps..."
rm -rf "$TOMCAT_HOME/webapps/docs"
rm -rf "$TOMCAT_HOME/webapps/examples"
rm -rf "$TOMCAT_HOME/webapps/host-manager"
rm -rf "$TOMCAT_HOME/webapps/manager"
rm -rf "$TOMCAT_HOME/webapps/ROOT"

# Create minimal ROOT webapp (placeholder — overwritten by setup-static-files.sh if landing page enabled)
mkdir -p "$TOMCAT_HOME/webapps/ROOT"
cat > "$TOMCAT_HOME/webapps/ROOT/index.html" << 'EOF'
<!DOCTYPE html>
<html>
<head><title>Service</title></head>
<body><p>OK</p></body>
</html>
EOF

# Set final permissions
chown -R "$TOMCAT_USER":"$TOMCAT_USER" "$TOMCAT_HOME"

# Create systemd service
log_info "Creating Tomcat systemd service..."
cat > /etc/systemd/system/tomcat.service << EOF
[Unit]
Description=Apache Tomcat Web Application Container
After=network.target

[Service]
Type=forking

User=$TOMCAT_USER
Group=$TOMCAT_USER

Environment="JAVA_HOME=$JAVA_HOME"
Environment="CATALINA_HOME=$TOMCAT_HOME"
Environment="CATALINA_BASE=$TOMCAT_HOME"
Environment="CATALINA_PID=$TOMCAT_HOME/temp/tomcat.pid"

ExecStart=$TOMCAT_HOME/bin/startup.sh
ExecStop=$TOMCAT_HOME/bin/shutdown.sh

# Restart on failure
Restart=on-failure
RestartSec=10

# Security
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable tomcat

log_success "Apache Tomcat $TOMCAT_VERSION installation complete!"
log_info "  Home: $TOMCAT_HOME"
log_info "  Bind: $TOMCAT_BIND_ADDRESS:$TOMCAT_HTTP_PORT"
log_info "  Service: systemctl start tomcat"
