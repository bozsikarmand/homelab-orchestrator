#!/usr/bin/env bash
# run-utplsql.sh — compile and run the utPLSQL suites for the APEX LIB schema.
#
# Runs against the APEX database VM (Oracle XE + APEX). The framework
# (utPLSQL v3) is installed into the LIB schema on first use and reused
# afterwards. Results are reported both on the console (documentation
# reporter) and as JUnit XML for CI artifacts.
#
# Required environment:
#   ORACLE_LIB_PASSWORD   password of the LIB schema user
# Optional:
#   ORACLE_VM             SSH target (default deploy@192.168.100.150)
#   ORACLE_JUMP           SSH jump host (default root@192.168.1.156)
#   ORACLE_PDB            PDB name (default FREEPDB1)
#   SSH_KEY               private key path for the SSH targets
#   UTPLSQL_VERSION       utPLSQL release (default 3.1.14)
#
# Usage: ORACLE_LIB_PASSWORD=... scripts/run-utplsql.sh
set -euo pipefail

ORACLE_VM="${ORACLE_VM:-deploy@192.168.100.150}"
ORACLE_JUMP="${ORACLE_JUMP:-root@192.168.1.156}"
ORACLE_PDB="${ORACLE_PDB:-FREEPDB1}"
UTPLSQL_VERSION="${UTPLSQL_VERSION:-3.1.14}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/terraform-deploy}"
UT_DIR="packages/services/apex/terraform/modules/provisioner-db/scripts/sql/ut"
RESULT_XML="${UT_RESULT_XML:-utplsql-results.xml}"

if [[ -z "${ORACLE_LIB_PASSWORD:-}" ]]; then
  echo "ERROR: ORACLE_LIB_PASSWORD is required" >&2
  exit 1
fi

SSH_OPTS=(-i "$SSH_KEY" -o StrictHostKeyChecking=accept-new -o BatchMode=yes
  -o ConnectTimeout=10 -o "ProxyCommand=ssh -i $SSH_KEY -o StrictHostKeyChecking=accept-new -o BatchMode=yes -W %h:%p $ORACLE_JUMP")

echo "==> utPLSQL $UTPLSQL_VERSION against LIB@$ORACLE_PDB on $ORACLE_VM"

# Remote runner: executes a SQL script from stdin as the LIB user.
run_sql() {
  ssh "${SSH_OPTS[@]}" "$ORACLE_VM" \
    "sudo su - oracle -c 'source /etc/profile.d/oracle.sh && sqlplus -s -L \"lib/${ORACLE_LIB_PASSWORD}@//localhost:1521/${ORACLE_PDB}\"'"
}

# --- 1. Ensure the utPLSQL framework is present in LIB -----------------------
if ! echo "set heading off feed off
select 'installed' from user_objects where object_name = 'UT' and object_type = 'PACKAGE' and rownum = 1;
exit" | run_sql | grep -q installed; then
  echo "==> utPLSQL not found in LIB — installing $UTPLSQL_VERSION (one-time)"
  ssh "${SSH_OPTS[@]}" "$ORACLE_VM" bash -s <<REMOTE
set -e
cd /tmp
rm -rf utPLSQL utPLSQL.zip
curl -fsSL "https://github.com/utPLSQL/utPLSQL/releases/download/v${UTPLSQL_VERSION}/utPLSQL.zip" -o utPLSQL.zip
unzip -q utPLSQL.zip -d utPLSQL
# Headless install into the LIB schema (installer arg: target schema).
cd utPLSQL/source
sudo su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba" <<SQL
define ut3_user=LIB
@install.sql
SQL
REMOTE
fi

# --- 2. Compile the test packages --------------------------------------------
echo "==> compiling test packages"
{
  echo "set define off"
  for f in "$UT_DIR"/*.pks "$UT_DIR"/*.pkb; do
    echo "prompt compiling $(basename "$f")"
    cat "$f"
  done
  echo "exit"
} | run_sql | tee /tmp/utplsql-compile.log

if grep -qiE 'ORA-[0-9]{5}|PLS-[0-9]{5}' /tmp/utplsql-compile.log; then
  echo "ERROR: compilation failed (see above)" >&2
  exit 1
fi

# --- 3. Run the suites --------------------------------------------------------
echo "==> running suites (console report)"
ssh "${SSH_OPTS[@]}" "$ORACLE_VM" \
  "sudo su - oracle -c 'source /etc/profile.d/oracle.sh && sqlplus -s -L \"lib/${ORACLE_LIB_PASSWORD}@//localhost:1521/${ORACLE_PDB}\"'" <<'SQL'
set serveroutput on size unlimited
select * from table(ut.run(ut_varchar2_list('lib'), ut_documentation_reporter()));
exit
SQL

echo "==> writing JUnit report"
ssh "${SSH_OPTS[@]}" "$ORACLE_VM" \
  "sudo su - oracle -c 'source /etc/profile.d/oracle.sh && sqlplus -s -L \"lib/${ORACLE_LIB_PASSWORD}@//localhost:1521/${ORACLE_PDB}\"'" <<'SQL'
set pagesize 0 linesize 4000 long 1000000 trimspool on
spool /tmp/utplsql-junit.xml
select * from table(ut.run(ut_varchar2_list('lib'), ut_junit_reporter()));
spool off
exit
SQL

# JUnit XML lives on the VM; fetch it for the CI artifact.
scp -q -O "${SSH_OPTS[@]}" "$ORACLE_VM:/tmp/utplsql-junit.xml" "$RESULT_XML"

echo "==> results written to $RESULT_XML"
cat "$RESULT_XML"

# --- 4. Exit code from the JUnit XML ------------------------------------------
if grep -qE 'failures="[1-9]|errors="[1-9]' "$RESULT_XML"; then
  echo "==> utPLSQL: FAILURES present" >&2
  exit 1
fi
if ! grep -q '<testsuite' "$RESULT_XML"; then
  echo "==> utPLSQL: no test suite found in output" >&2
  exit 1
fi
echo "==> utPLSQL: all green"
