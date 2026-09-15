#!/usr/bin/env bash
# run-utplsql.sh — compile and run the utPLSQL suites for the APEX LIB schema.
#
# Separation of concerns (nothing lands in the LIB application schema):
#   UT3       — the utPLSQL framework, installed once by this harness
#   LIB_TEST  — the test packages (sql/ut), with execute grants + synonyms
#               on the LIB packages they exercise
#   LIB       — application packages, untouched
#
# Runs against the APEX database VM (Oracle XE + APEX) over SSH. Results
# are reported on the console (documentation reporter) and as JUnit XML.
#
# Required environment:
#   ORACLE_LIB_PASSWORD   password of the LIB schema user (read-only use:
#                         the harness never creates/modifies objects in LIB)
# Optional:
#   ORACLE_VM             SSH target (default deploy@192.168.100.150)
#   ORACLE_JUMP           SSH jump host (default root@192.168.1.156)
#   ORACLE_PDB            PDB name (default FREEPDB1)
#   ORACLE_TEST_PASSWORD  password for the created LIB_TEST user
#                         (default: random, only needed on first install)
#   SSH_KEY               private key path for the SSH targets
#   UTPLSQL_VERSION       utPLSQL release (default 3.1.14)
#
# Usage: ORACLE_LIB_PASSWORD=... scripts/run-utplsql.sh
set -euo pipefail

ORACLE_VM="${ORACLE_VM:-deploy@192.168.100.150}"
ORACLE_JUMP="${ORACLE_JUMP:-root@192.168.1.156}"
ORACLE_PDB="${ORACLE_PDB:-FREEPDB1}"
UTPLSQL_VERSION="${UTPLSQL_VERSION:-3.1.14}"
ORACLE_TEST_PASSWORD="${ORACLE_TEST_PASSWORD:-$(head -c 24 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 20)}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/terraform-deploy}"
UT_DIR="packages/services/apex/terraform/modules/provisioner-db/scripts/sql/ut"
RESULT_XML="${UT_RESULT_XML:-utplsql-results.xml}"

if [[ -z "${ORACLE_LIB_PASSWORD:-}" ]]; then
  echo "ERROR: ORACLE_LIB_PASSWORD is required" >&2
  exit 1
fi

SSH_OPTS=(-i "$SSH_KEY" -o StrictHostKeyChecking=accept-new -o BatchMode=yes
  -o ConnectTimeout=10 -o "ProxyCommand=ssh -i $SSH_KEY -o StrictHostKeyChecking=accept-new -o BatchMode=yes -W %h:%p $ORACLE_JUMP")

echo "==> utPLSQL $UTPLSQL_VERSION — suites in LIB_TEST, LIB read-only, on $ORACLE_VM"

# Remote runner: executes a SQL script from stdin as sysdba (sudo oracle).
run_as_sys() {
  ssh "${SSH_OPTS[@]}" "$ORACLE_VM" \
    "sudo su - oracle -c 'source /etc/profile.d/oracle.sh && sqlplus -s -L \"/ as sysdba\"'"
}

# Remote runner as the test user (for compilation + execution).
run_as_test() {
  ssh "${SSH_OPTS[@]}" "$ORACLE_VM" \
    "sudo su - oracle -c 'source /etc/profile.d/oracle.sh && sqlplus -s -L \"lib_test/${ORACLE_TEST_PASSWORD}@//localhost:1521/${ORACLE_PDB}\"'"
}

# --- 1. Ensure the UT3 framework schema --------------------------------------
if ! echo "set heading off feed off
select 'installed' from dba_users where username = 'UT3';
exit" | run_as_sys | grep -q installed; then
  echo "==> UT3 not found — installing utPLSQL $UTPLSQL_VERSION (one-time)"
  ssh "${SSH_OPTS[@]}" "$ORACLE_VM" bash -s <<REMOTE
set -e
cd /tmp
rm -rf utPLSQL utPLSQL.zip
curl -fsSL "https://github.com/utPLSQL/utPLSQL/releases/download/v${UTPLSQL_VERSION}/utPLSQL.zip" -o utPLSQL.zip
unzip -q utPLSQL.zip -d utPLSQL
cd utPLSQL/source
sudo su - oracle -c "source /etc/profile.d/oracle.sh && sqlplus -s / as sysdba" <<'SQL'
define ut3_user=UT3
define ut3_password=${ORACLE_TEST_PASSWORD}_fw
@install.sql
SQL
REMOTE
fi

# --- 2. Ensure the LIB_TEST schema + grants -----------------------------------
echo "==> ensuring LIB_TEST schema and grants"
run_as_sys <<SQL
set define off
declare
  l_count number;
begin
  select count(*) into l_count from dba_users where username = 'LIB_TEST';
  if l_count = 0 then
    execute immediate q'[create user lib_test identified by "${ORACLE_TEST_PASSWORD}" default tablespace users quota 20m on users]';
  else
    execute immediate 'alter user lib_test identified by "${ORACLE_TEST_PASSWORD}"';
  end if;
end;
/
grant create session, create procedure, create sequence, create table, create synonym to lib_test;

-- framework access: execute grant + private synonym for every UT3
-- package/type (tests call the API unqualified)
begin
  for r in (select object_name from dba_objects where owner = 'UT3'
            and object_type in ('PACKAGE','TYPE') and status = 'VALID') loop
    execute immediate 'grant execute on ut3.' || r.object_name || ' to lib_test';
    begin
      execute immediate 'create or replace synonym lib_test.' || r.object_name || ' for ut3.' || r.object_name;
    exception when others then null;
    end;
  end loop;
end;
/

-- access to the packages under test + private synonyms (LIB stays clean)
begin
  for r in (select object_name from dba_objects where owner = 'LIB'
            and object_type = 'PACKAGE' and status = 'VALID') loop
    execute immediate 'grant execute on lib.' || r.object_name || ' to lib_test';
    begin
      execute immediate 'create or replace synonym lib_test.' || r.object_name || ' for lib.' || r.object_name;
    exception when others then null;
    end;
  end loop;
end;
/
exit
SQL

# --- 3. Compile the test packages into LIB_TEST -------------------------------
echo "==> compiling test packages into LIB_TEST"
{
  echo "set define off"
  for f in "$UT_DIR"/*.pks "$UT_DIR"/*.pkb; do
    echo "prompt compiling $(basename "$f")"
    cat "$f"
  done
  echo "exit"
} | run_as_test | tee /tmp/utplsql-compile.log

if grep -qiE 'ORA-[0-9]{5}|PLS-[0-9]{5}' /tmp/utplsql-compile.log; then
  echo "ERROR: compilation failed (see above)" >&2
  exit 1
fi

# --- 4. Run the suites ---------------------------------------------------------
echo "==> running suites (console report)"
run_as_test <<'SQL'
set serveroutput on size unlimited
select * from table(ut.run(ut_varchar2_list('lib_test'), ut_documentation_reporter()));
exit
SQL

echo "==> writing JUnit report"
run_as_test <<'SQL'
set pagesize 0 linesize 4000 long 1000000 trimspool on
spool /tmp/utplsql-junit.xml
select * from table(ut.run(ut_varchar2_list('lib_test'), ut_junit_reporter()));
spool off
exit
SQL

# JUnit XML lives on the VM; fetch it for the CI artifact.
scp -q -O "${SSH_OPTS[@]}" "$ORACLE_VM:/tmp/utplsql-junit.xml" "$RESULT_XML"

echo "==> results written to $RESULT_XML"
cat "$RESULT_XML"

# --- 5. Exit code from the JUnit XML -------------------------------------------
if grep -qE 'failures="[1-9]|errors="[1-9]' "$RESULT_XML"; then
  echo "==> utPLSQL: FAILURES present" >&2
  exit 1
fi
if ! grep -q '<testsuite' "$RESULT_XML"; then
  echo "==> utPLSQL: no test suite found in output" >&2
  exit 1
fi
echo "==> utPLSQL: all green"
