-- Theatre scraper schema additions: external_url + last_scraped_at on
-- nxs_performances so the scraper can de-duplicate / refresh records.
-- Idempotent — re-runnable.
ALTER SESSION SET CONTAINER = FREEPDB1;
SET DEFINE OFF
SET SERVEROUTPUT ON

DECLARE
  l_cnt NUMBER;
BEGIN
  -- external_url
  SELECT COUNT(*) INTO l_cnt FROM dba_tab_columns
    WHERE owner='NXS' AND table_name='NXS_PERFORMANCES' AND column_name='EXTERNAL_URL';
  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE NXS.nxs_performances ADD external_url VARCHAR2(500)';
  END IF;

  -- external_id
  SELECT COUNT(*) INTO l_cnt FROM dba_tab_columns
    WHERE owner='NXS' AND table_name='NXS_PERFORMANCES' AND column_name='EXTERNAL_ID';
  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE NXS.nxs_performances ADD external_id VARCHAR2(100)';
  END IF;

  -- last_scraped_at
  SELECT COUNT(*) INTO l_cnt FROM dba_tab_columns
    WHERE owner='NXS' AND table_name='NXS_PERFORMANCES' AND column_name='LAST_SCRAPED_AT';
  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE NXS.nxs_performances ADD last_scraped_at TIMESTAMP';
  END IF;

  -- Functional unique index: enforce (tenant_id, external_url) uniqueness
  -- only for rows where external_url IS NOT NULL — manually-created
  -- performances (no external URL) can coexist freely.
  SELECT COUNT(*) INTO l_cnt FROM dba_indexes
    WHERE owner='NXS' AND index_name='NXS_PERFORMANCES_EXTURL_UQ';
  IF l_cnt = 0 THEN
    EXECUTE IMMEDIATE 'CREATE UNIQUE INDEX NXS.nxs_performances_exturl_uq '
      || 'ON NXS.nxs_performances ('
      || '  CASE WHEN external_url IS NOT NULL THEN tenant_id END, '
      || '  external_url)';
  END IF;
END;
/

-- Replace generic seeded demo venues with the real Vígszínház venues for the
-- Default tenant. We delete first only when the venue has no performances /
-- assignments yet (safety: keeps any user-edited rows).
DECLARE
  l_tenant NUMBER;
  l_n NUMBER;
BEGIN
  BEGIN
    SELECT id INTO l_tenant FROM lib.lib_tenants WHERE slug = 'default';
  EXCEPTION
    WHEN NO_DATA_FOUND THEN
      DBMS_OUTPUT.PUT_LINE('No default tenant found — skipping Vígszínház venue seed');
      RETURN;
  END;

  -- Drop "Nagyszínpad" / "Stúdiószínpad" demo seeds if they have no perfs/assignments
  FOR r IN (
    SELECT v.id, v.name FROM nxs.nxs_venues v
    WHERE v.tenant_id = l_tenant
      AND v.name IN ('Nagyszínpad','Stúdiószínpad','Nagyszinpad','Studioszinpad')
      AND NOT EXISTS (SELECT 1 FROM nxs.nxs_performances p WHERE p.venue_id = v.id)
  ) LOOP
    DELETE FROM nxs.nxs_user_venues WHERE venue_id = r.id;
    DELETE FROM nxs.nxs_venues WHERE id = r.id;
  END LOOP;

  -- Drop the demo performances entirely so the scraper can repopulate cleanly
  DELETE FROM nxs.nxs_performances WHERE tenant_id = l_tenant AND external_url IS NULL;

  -- Drop the venues that those demo performances were attached to as well, if empty
  FOR r IN (
    SELECT v.id FROM nxs.nxs_venues v
    WHERE v.tenant_id = l_tenant
      AND v.name IN ('Nagyszínpad','Stúdiószínpad','Nagyszinpad','Studioszinpad')
      AND NOT EXISTS (SELECT 1 FROM nxs.nxs_performances p WHERE p.venue_id = v.id)
  ) LOOP
    DELETE FROM nxs.nxs_user_venues WHERE venue_id = r.id;
    DELETE FROM nxs.nxs_venues WHERE id = r.id;
  END LOOP;

  -- Insert Vígszínház venues (matched by name, idempotent)
  MERGE INTO nxs.nxs_venues v USING (
    SELECT 'Vígszínház'    AS name, 'Vígszínház'    AS name_en, 'Szent István krt. 14' AS address, 800 AS capacity, '#3B82F6' AS color FROM dual
    UNION ALL SELECT 'Pesti Színház',   'Pesti Színház',   'Váci u. 9',          550, '#10B981' FROM dual
    UNION ALL SELECT 'Házi Színpad',    'Studio Stage',    'Szent István krt. 14', 100, '#F59E0B' FROM dual
    UNION ALL SELECT 'Víg Szalon',      'Víg Salon',       'Szent István krt. 14',  60, '#8B5CF6' FROM dual
  ) s ON (v.tenant_id = l_tenant AND v.name = s.name)
  WHEN NOT MATCHED THEN
    INSERT (tenant_id, name, name_en, address, city, postal_code, capacity, badge_color, status)
    VALUES (l_tenant, s.name, s.name_en, s.address, 'Budapest', '1137', s.capacity, s.color, 'active');

  COMMIT;

  SELECT COUNT(*) INTO l_n FROM nxs.nxs_venues WHERE tenant_id = l_tenant;
  DBMS_OUTPUT.PUT_LINE('Vígszínház venues seeded; total venues for tenant: ' || l_n);
END;
/
EXIT;
