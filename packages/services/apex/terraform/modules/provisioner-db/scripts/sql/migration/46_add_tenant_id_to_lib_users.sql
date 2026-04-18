-- Add tenant_id FK to lib_users.
--
-- lib_tenant_pkg.assign_user / get_current_tenant_id read and write
-- this column. lib_tenants is created by migration 40, so the FK can
-- reference it. Default NULL = "no tenant assigned yet".

PROMPT ======================================
PROMPT Adding tenant_id column to LIB.lib_users
PROMPT ======================================

DECLARE
  l_cnt NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_cnt FROM dba_tab_columns
   WHERE owner='LIB' AND table_name='LIB_USERS' AND column_name='TENANT_ID';
  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE LIB.lib_users ADD tenant_id NUMBER';
    EXECUTE IMMEDIATE 'ALTER TABLE LIB.lib_users ADD CONSTRAINT fk_lib_users_tenant '
                   || 'FOREIGN KEY (tenant_id) REFERENCES LIB.lib_tenants(id) ON DELETE SET NULL';
    EXECUTE IMMEDIATE 'CREATE INDEX LIB.idx_lib_users_tenant ON LIB.lib_users(tenant_id)';
    DBMS_OUTPUT.PUT_LINE('  ✓ added tenant_id NUMBER + FK to lib_tenants');
  ELSE
    DBMS_OUTPUT.PUT_LINE('  - tenant_id already exists');
  END IF;
END;
/

COMMIT;
PROMPT ✓ done
