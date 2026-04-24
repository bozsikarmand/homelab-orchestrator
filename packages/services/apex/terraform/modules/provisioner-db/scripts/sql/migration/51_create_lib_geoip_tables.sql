-- Migration: GeoIP lookup tables (MaxMind GeoLite2-City)
-- Description:
--   Creates LIB.lib_geoip_locations and LIB.lib_geoip_blocks_v4 tables +
--   the CENTRAL synonyms and grants so the workspace package lib_geoip_pkg
--   can lookup country / city / continent / subdivision / postal / time
--   zone / lat-long / accuracy directly from an IPv4 address.
--
--   Data is not loaded here — see nexus/scripts/refresh-geoip-data.sh,
--   which downloads GeoLite2-City-CSV from MaxMind (AccountID + LicenseKey
--   from env vars), preprocesses Blocks-IPv4 to add numeric start_ip /
--   end_ip range columns, and SQL*Loaders TRUNCATE+APPEND into these
--   tables.
-- Created: 2026-04-24
-- Schema: LIB (synonyms in &workspace_schema)

PROMPT ======================================
PROMPT Creating LIB.lib_geoip_locations + LIB.lib_geoip_blocks_v4
PROMPT ======================================

DECLARE
  l_cnt NUMBER;
  PROCEDURE run(s VARCHAR2) IS BEGIN EXECUTE IMMEDIATE s; END;
BEGIN
  SELECT COUNT(*) INTO l_cnt FROM dba_tables
   WHERE owner='LIB' AND table_name='LIB_GEOIP_LOCATIONS';
  IF l_cnt = 0 THEN
    run('
CREATE TABLE LIB.lib_geoip_locations (
  geoname_id              NUMBER PRIMARY KEY,
  locale_code             VARCHAR2(10),
  continent_code          VARCHAR2(2),
  continent_name          VARCHAR2(30),
  country_iso_code        VARCHAR2(2),
  country_name            VARCHAR2(100),
  subdivision_1_iso_code  VARCHAR2(10),
  subdivision_1_name      VARCHAR2(100),
  subdivision_2_iso_code  VARCHAR2(10),
  subdivision_2_name      VARCHAR2(100),
  city_name               VARCHAR2(100),
  metro_code              VARCHAR2(10),
  time_zone               VARCHAR2(50),
  is_in_european_union    NUMBER(1)
)');
    DBMS_OUTPUT.PUT_LINE('  + LIB.lib_geoip_locations created');
  ELSE
    DBMS_OUTPUT.PUT_LINE('  - LIB.lib_geoip_locations already exists');
  END IF;

  SELECT COUNT(*) INTO l_cnt FROM dba_tables
   WHERE owner='LIB' AND table_name='LIB_GEOIP_BLOCKS_V4';
  IF l_cnt = 0 THEN
    run('
CREATE TABLE LIB.lib_geoip_blocks_v4 (
  network                        VARCHAR2(18),
  start_ip                       NUMBER NOT NULL,
  end_ip                         NUMBER NOT NULL,
  geoname_id                     NUMBER,
  registered_country_geoname_id  NUMBER,
  represented_country_geoname_id NUMBER,
  is_anonymous_proxy             NUMBER(1),
  is_satellite_provider          NUMBER(1),
  postal_code                    VARCHAR2(10),
  latitude                       NUMBER,
  longitude                      NUMBER,
  accuracy_radius                NUMBER,
  is_anycast                     NUMBER(1)
)');
    run('CREATE INDEX LIB.idx_lib_geoip_blocks_v4_start ON LIB.lib_geoip_blocks_v4(start_ip)');
    DBMS_OUTPUT.PUT_LINE('  + LIB.lib_geoip_blocks_v4 + index created');
  ELSE
    DBMS_OUTPUT.PUT_LINE('  - LIB.lib_geoip_blocks_v4 already exists');
  END IF;
END;
/

-- Grants so the CENTRAL workspace (where lib_geoip_pkg lives) can read
-- and the refresh script can reload via CENTRAL credentials.
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_geoip_locations TO &workspace_schema;
GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_geoip_blocks_v4 TO &workspace_schema;

DECLARE
  l_cnt NUMBER;
  PROCEDURE syn(p_tbl VARCHAR2) IS
    l_c NUMBER;
  BEGIN
    SELECT COUNT(*) INTO l_c FROM dba_synonyms
     WHERE owner=UPPER('&workspace_schema') AND synonym_name=UPPER(p_tbl);
    IF l_c = 0 THEN
      EXECUTE IMMEDIATE 'CREATE SYNONYM &workspace_schema..' || p_tbl ||
                        ' FOR LIB.' || p_tbl;
      DBMS_OUTPUT.PUT_LINE('  + synonym &workspace_schema..' || p_tbl);
    END IF;
  END;
BEGIN
  syn('lib_geoip_locations');
  syn('lib_geoip_blocks_v4');
END;
/

COMMIT;
PROMPT OK migration 51 complete
PROMPT ======================================
