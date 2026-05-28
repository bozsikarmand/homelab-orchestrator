#!/bin/bash
# Manual fix for APEX AI Skills on an already-deployed DB VM
# Run this as root on the DB VM (apex-db, 192.168.100.150)

set -euo pipefail

SQLCL_BIN="/opt/oracle/sqlcl/bin/sql"

if [[ ! -x "$SQLCL_BIN" ]]; then
    echo "ERROR: SQLcl not found at $SQLCL_BIN"
    exit 1
fi

# Find actual Java 17 installation path
JAVA_HOME=""

# 1. Try symlink resolution
if [[ -L "/usr/lib/jvm/java-17-openjdk" ]]; then
    JAVA_HOME=$(readlink -f /usr/lib/jvm/java-17-openjdk 2>/dev/null || true)
fi

# 2. Try versioned directory
if [[ -z "$JAVA_HOME" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]]; then
    JAVA_HOME=$(find /usr/lib/jvm -maxdepth 1 -type d -name 'java-17-openjdk*' -print -quit 2>/dev/null || true)
fi

# 3. Fallback to alternatives
if [[ -z "$JAVA_HOME" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]]; then
    JAVA_HOME=$(alternatives --display java 2>/dev/null | grep -oP 'link currently points to \K.+' | sed 's|/bin/java||' | head -1 || true)
fi

if [[ -z "$JAVA_HOME" ]] || [[ ! -x "$JAVA_HOME/bin/java" ]]; then
    echo "ERROR: Could not find Java 17 installation"
    echo "Contents of /usr/lib/jvm:"
    ls -la /usr/lib/jvm/ 2>/dev/null || true
    echo ""
    echo "Alternatives java output:"
    alternatives --display java 2>/dev/null || true
    exit 1
fi

echo "Found Java 17 at: $JAVA_HOME"
echo "Java version:"
"$JAVA_HOME/bin/java" -version 2>&1 | head -1

echo ""
echo "Installing APEX AI Skills via SQLcl (skills sync)..."
echo ""

# Run as oracle user so skills land in oracle's home directory
su - oracle -c "export JAVA_HOME=$JAVA_HOME; export PATH=\$JAVA_HOME/bin:/opt/oracle/sqlcl/bin:\$PATH; sql /nolog <<'SKILLEOF'
skills sync
exit
SKILLEOF
"

echo ""
echo "Done. Check /var/log/apex-ai-skills.log for details."
