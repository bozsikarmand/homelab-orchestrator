#!/usr/bin/env bash
# run-utplsql.sh — compile and run the utPLSQL suites for the APEX LIB schema.
#
# Separation of concerns (nothing lands in the LIB application schema):
#   UT3       — the utPLSQL framework, installed once by this harness
#   LIB_TEST  — the test packages (sql/ut), with execute grants + synonyms
#               on the LIB packages they exercise
#   LIB       — application packages, untouched
#
# Executors (how the SQL reaches the database):
#   UT_EXECUTOR=ssh    homelab topology: SSH -> jump host -> DB VM, sqlplus
#                      as the local oracle user via sudo (default)
#   UT_EXECUTOR=direct single machine with a local sqlplus client and direct
#                      network access to the database (tenant setups)
#
# Results are reported on the console (documentation reporter) and as JUnit
# XML for CI artifacts.
#
# Required environment:
#   ssh:     ORACLE_LIB_PASSWORD, ORACLE_VM, ORACLE_JUMP, SSH_KEY
#   direct:  ORACLE_LIB_PASSWORD, ORACLE_SYS_CONNECT (e.g.
#            'sys/secret@dbhost:1521/FREEPDB1 as sysdba'),
#            ORACLE_TEST_CONNECT ('lib_test/...@dbhost:1521/FREEPDB1')
# Optional:
#   ORACLE_PDB            PDB name (ssh executor, default FREEPDB1)
#   ORACLE_TEST_PASSWORD  password for the created LIB_TEST user
#                         (default: random, only needed on first install)
#   UTPLSQL_VERSION       utPLSQL release (default 3.1.14)
#
# Usage: ORACLE_LIB_PASSWORD=... scripts/run-utplsql.sh
set -euo pipefail

UT_EXECUTOR="${UT_EXECUTOR:-ssh}"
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
if [[ "$UT_EXECUTOR" == "direct" && -z "${ORACLE_SYS_CONNECT:-}" ]]; then
  echo "ERROR: ORACLE_SYS_CONNECT is required for the direct executor" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Executor backends — every backend implements the same four primitives.
# ---------------------------------------------------------------------------

if [[ "$UT_EXECUTOR" == "ssh" ]]; then
  SSH_OPTS=(-i "$SSH_KEY" -o StrictHostKeyChecking=accept-new -o BatchMode=yes
    -o ConnectTimeout=10 -o "ProxyCommand=ssh -i $SSH_KEY -o StrictHostKeyChecking=accept-new -o BatchMode=yes -W %h:%p $ORACLE_JUMP")

  run_as_sys() { # SQL on stdin, executed as SYSDBA
    ssh "${SSH_OPTS[@]}" "$ORACLE_VM" \
      "sudo su - oracle -c 'source /etc/profile.d/oracle.sh && sqlplus -s -L \"/ as sysdba\"'"
  }
  run_as_test() { # SQL on stdin, executed as LIB_TEST
    ssh "${SSH_OPTS[@]}" "$ORACLE_VM" \
      "sudo su - oracle -c 'source /etc/profile.d/oracle.sh && sqlplus -s -L \"lib_test/${ORACLE_TEST_PASSWORD}@//localhost:1521/${ORACLE_PDB}\"'"
  }
  install_framework() { # install utPLSQL into UT3 on the remote VM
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
  }
  fetch_report() { # remote path -> local file
    scp -q -O "${SSH_OPTS[@]}" "$ORACLE_VM:$1" "$2"
  }

elif [[ "$UT_EXECUTOR" == "direct" ]]; then
  if ! command -v sqlplus >/dev/null 2>&1; then
    echo "ERROR: sqlplus not found on PATH (direct executor)" >&2
    exit 1
  fi
  # derive the test-user connect string from the sys connect host part
  host_part="${ORACLE_SYS_CONNECT#*@}"
  host_part="${host_part%% *}"
  ORACLE_TEST_CONNECT="${ORACLE_TEST_CONNECT:-lib_test/${ORACLE_TEST_PASSWORD}@${host_part}}"

  run_as_sys() { sqlplus -s -L "$ORACLE_SYS_CONNECT" ; }
  run_as_test() { sqlplus -s -L "$ORACLE_TEST_CONNECT" ; }
  install_framework() {
    local tmp
    tmp="$(mktemp -d)"
    curl -fsSL "https://github.com/utPLSQL/utPLSQL/releases/download/v${UTPLSQL_VERSION}/utPLSQL.zip" -o "$tmp/utPLSQL.zip"
    unzip -q "$tmp/utPLSQL.zip" -d "$tmp/utPLSQL"
    ( cd "$tmp/utPLSQL/source" && sqlplus -s -L "$ORACLE_SYS_CONNECT" <<SQL
define ut3_user=UT3
define ut3_password=${ORACLE_TEST_PASSWORD}_fw
@install.sql
SQL
    )
    rm -rf "$tmp"
  }
  fetch_report() { cp "$1" "$2" ; }
  REPORT_TMP="$(mktemp -d)/utplsql-junit.xml"

else
  echo "ERROR: unknown UT_EXECUTOR '$UT_EXECUTOR' (ssh|direct)" >&2
  exit 1
fi

REPORT_TMP="${REPORT_TMP:-/tmp/utplsql-junit.xml}"

echo "==> utPLSQL $UTPLSQL_VERSION via '$UT_EXECUTOR' — suites in LIB_TEST, LIB read-only"

# --- 1. Ensure the UT3 framework schema ---------------------------------------
if ! echo "set heading off feed off
select 'installed' from dba_users where username = 'UT3';
exit" | run_as_sys | grep -q installed; then
  echo "==> UT3 not found — installing utPLSQL $UTPLSQL_VERSION (one-time)"
  install_framework
fi

# --- 2. Ensure the LIB_TEST schema + grants ------------------------------------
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

# --- 3. Compile the test packages into LIB_TEST --------------------------------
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

# --- 4. Run the suites ----------------------------------------------------------
echo "==> running suites (console report)"
run_as_test <<'SQL'
set serveroutput on size unlimited
select * from table(ut.run(ut_varchar2_list('lib_test'), ut_documentation_reporter()));
exit
SQL

echo "==> writing JUnit report"
run_as_test <<SQL
set pagesize 0 linesize 4000 long 1000000 trimspool on
spool ${REPORT_TMP}
select * from table(ut.run(ut_varchar2_list('lib_test'), ut_junit_reporter()));
spool off
exit
SQL

fetch_report "$REPORT_TMP" "$RESULT_XML"

echo "==> results written to $RESULT_XML"
cat "$RESULT_XML"

# --- 5. Exit code from the JUnit XML ---------------------------------------------
if grep -qE 'failures="[1-9]|errors="[1-9]' "$RESULT_XML"; then
  echo "==> utPLSQL: FAILURES present" >&2
  exit 1
fi
if ! grep -q '<testsuite' "$RESULT_XML"; then
  echo "==> utPLSQL: no test suite found in output" >&2
  exit 1
fi
echo "==> utPLSQL: all green"
