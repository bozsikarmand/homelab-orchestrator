-- Migration: lib_session extra columns for GeoLite2 detail
-- Description:
--   Adds the GeoLite2-City fields that don't already exist on lib_session:
--   continent_name, subdivision_1_name (state / province), postal_code,
--   time_zone. country, city, latitude, longitude, accuracy (as
--   accuracy_radius) already existed from migration 27.
-- Created: 2026-04-24
-- Schema: LIB

PROMPT ======================================
PROMPT Adding geoip columns to LIB.lib_session
PROMPT ======================================

DECLARE
  PROCEDURE add_col(p_col VARCHAR2, p_ddl VARCHAR2) IS
    l_cnt NUMBER;
  BEGIN
    SELECT COUNT(*) INTO l_cnt FROM dba_tab_columns
     WHERE owner='LIB' AND table_name='LIB_SESSION' AND column_name=UPPER(p_col);
    IF l_cnt = 0 THEN
      EXECUTE IMMEDIATE 'ALTER TABLE LIB.lib_session ADD (' || p_ddl || ')';
      DBMS_OUTPUT.PUT_LINE('  + ' || p_col);
    ELSE
      DBMS_OUTPUT.PUT_LINE('  - ' || p_col || ' already exists');
    END IF;
  END;
BEGIN
  add_col('CONTINENT_NAME',     'continent_name     VARCHAR2(30)');
  add_col('SUBDIVISION_1_NAME', 'subdivision_1_name VARCHAR2(100)');
  add_col('POSTAL_CODE',        'postal_code        VARCHAR2(10)');
  add_col('TIME_ZONE',          'time_zone          VARCHAR2(50)');
END;
/

COMMIT;
PROMPT OK migration 52 complete
PROMPT ======================================
