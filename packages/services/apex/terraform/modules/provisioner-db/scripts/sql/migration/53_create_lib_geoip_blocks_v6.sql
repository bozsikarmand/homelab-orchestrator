-- Migration: GeoIP IPv6 block table (MaxMind GeoLite2-City)
-- Description:
--   Companion to 51 — IPv6 blocks are stored with start_ip / end_ip as
--   zero-padded 32-char lowercase hex strings. VARCHAR2(32) compares
--   lexicographically in the same order as the underlying 128-bit value,
--   which lets a plain b-tree index drive range lookups the same way
--   NUMBER does for v4. Oracle NUMBER can't hold 2^128 exactly, so hex
--   is the cleanest single-column representation.
-- Created: 2026-04-24
-- Schema: LIB (synonym in &workspace_schema)

PROMPT ======================================
PROMPT Creating LIB.lib_geoip_blocks_v6
PROMPT ======================================

DECLARE
  l_cnt NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_cnt FROM dba_tables
   WHERE owner='LIB' AND table_name='LIB_GEOIP_BLOCKS_V6';
  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE '
CREATE TABLE LIB.lib_geoip_blocks_v6 (
  network                        VARCHAR2(43),
  start_ip                       VARCHAR2(32) NOT NULL,
  end_ip                         VARCHAR2(32) NOT NULL,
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
)';
    EXECUTE IMMEDIATE 'CREATE INDEX LIB.idx_lib_geoip_blocks_v6_start ON LIB.lib_geoip_blocks_v6(start_ip)';
    DBMS_OUTPUT.PUT_LINE('  + LIB.lib_geoip_blocks_v6 + index created');
  ELSE
    DBMS_OUTPUT.PUT_LINE('  - LIB.lib_geoip_blocks_v6 already exists');
  END IF;
END;
/

GRANT SELECT, INSERT, UPDATE, DELETE ON LIB.lib_geoip_blocks_v6 TO &workspace_schema;

DECLARE
  l_cnt NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_cnt FROM dba_synonyms
   WHERE owner=UPPER('&workspace_schema') AND synonym_name='LIB_GEOIP_BLOCKS_V6';
  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE 'CREATE SYNONYM &workspace_schema..lib_geoip_blocks_v6 FOR LIB.lib_geoip_blocks_v6';
    DBMS_OUTPUT.PUT_LINE('  + synonym &workspace_schema..lib_geoip_blocks_v6');
  END IF;
END;
/

COMMIT;
PROMPT OK migration 53 complete
PROMPT ======================================
