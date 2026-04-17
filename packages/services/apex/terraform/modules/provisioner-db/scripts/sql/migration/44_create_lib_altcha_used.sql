-- lib_altcha_used: replay-protection table for the Altcha PoW captcha.
-- Each successful verify_solution() insert here keeps the signature unique
-- so the same challenge cannot be replayed. Old rows are pruned by
-- lib_altcha_pkg.purge_used (schedule daily).

PROMPT ======================================
PROMPT Creating LIB.lib_altcha_used
PROMPT ======================================

DECLARE
  l_cnt NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_cnt FROM dba_tables WHERE owner='LIB' AND table_name='LIB_ALTCHA_USED';
  IF l_cnt > 0 THEN
    DBMS_OUTPUT.PUT_LINE('LIB.lib_altcha_used already exists, skipping');
    RETURN;
  END IF;

  EXECUTE IMMEDIATE q'[
    CREATE TABLE LIB.lib_altcha_used (
      signature  VARCHAR2(64) NOT NULL,
      used_at    TIMESTAMP    DEFAULT SYSTIMESTAMP NOT NULL,
      CONSTRAINT pk_lib_altcha_used PRIMARY KEY (signature)
    )]';

  EXECUTE IMMEDIATE 'CREATE INDEX LIB.idx_lib_altcha_used_used_at ON LIB.lib_altcha_used(used_at)';
END;
/

-- Grant + synonym so CENTRAL (and lib_altcha_pkg) can read/insert.
DECLARE
  l_workspace_schema VARCHAR2(30) := UPPER('&workspace_schema');
BEGIN
  EXECUTE IMMEDIATE 'GRANT SELECT, INSERT, DELETE ON LIB.lib_altcha_used TO ' || l_workspace_schema;
  BEGIN
    EXECUTE IMMEDIATE 'CREATE OR REPLACE SYNONYM ' || l_workspace_schema || '.lib_altcha_used FOR LIB.lib_altcha_used';
  EXCEPTION WHEN OTHERS THEN NULL; END;
END;
/

PROMPT  ✓ lib_altcha_used created (table + index + grants + synonym)
COMMIT;
