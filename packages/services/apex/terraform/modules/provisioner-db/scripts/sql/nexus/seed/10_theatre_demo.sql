-- Theatre demo seed: 2 venues, 3 assignment roles, 3 sample performances
-- for the Default tenant. Idempotent (MERGE on natural keys).
ALTER SESSION SET CONTAINER = FREEPDB1;
ALTER SESSION SET CURRENT_SCHEMA = CENTRAL;
SET DEFINE OFF
SET SERVEROUTPUT ON

DECLARE
  l_tenant_id    NUMBER;
  l_venue_main   NUMBER;
  l_venue_studio NUMBER;
  l_perf_count   NUMBER;
BEGIN
  BEGIN
    SELECT id INTO l_tenant_id FROM lib.lib_tenants WHERE slug = 'default';
  EXCEPTION
    WHEN NO_DATA_FOUND THEN
      DBMS_OUTPUT.PUT_LINE('No default tenant found — skipping theatre demo seed');
      RETURN;
  END;

  -- Venues
  MERGE INTO nxs_venues v USING (
    SELECT 'Nagyszínpad' AS name, 'Main Stage' AS name_en, 'Andrássy út 22' AS address,
           'Budapest' AS city, '1061' AS postal_code, '+36 1 234 5678' AS phone,
           'main@nexus.test' AS email, 800 AS capacity, '#3B82F6' AS badge_color FROM dual
    UNION ALL
    SELECT 'Stúdiószínpad', 'Studio Stage', 'Andrássy út 22', 'Budapest', '1061',
           '+36 1 234 5679', 'studio@nexus.test', 120, '#10B981' FROM dual
  ) s ON (v.tenant_id = l_tenant_id AND v.name = s.name)
  WHEN NOT MATCHED THEN
    INSERT (tenant_id, name, name_en, address, city, postal_code, phone, email, capacity, badge_color, status)
    VALUES (l_tenant_id, s.name, s.name_en, s.address, s.city, s.postal_code, s.phone, s.email, s.capacity, s.badge_color, 'active');

  SELECT id INTO l_venue_main   FROM nxs_venues WHERE tenant_id = l_tenant_id AND name = 'Nagyszínpad';
  SELECT id INTO l_venue_studio FROM nxs_venues WHERE tenant_id = l_tenant_id AND name = 'Stúdiószínpad';

  -- Assignment roles (tenant-scoped)
  MERGE INTO nxs_assignment_roles r USING (
    SELECT 'Rendező' AS name, '#EF4444' AS color, 10 AS sort_order FROM dual
    UNION ALL SELECT 'Színész', '#3B82F6', 20 FROM dual
    UNION ALL SELECT 'Hangtechnikus', '#F59E0B', 30 FROM dual
    UNION ALL SELECT 'Világosító', '#8B5CF6', 40 FROM dual
    UNION ALL SELECT 'Súgó', '#10B981', 50 FROM dual
  ) s ON (r.tenant_id = l_tenant_id AND r.name = s.name)
  WHEN NOT MATCHED THEN
    INSERT (tenant_id, name, color, sort_order, is_active)
    VALUES (l_tenant_id, s.name, s.color, s.sort_order, 1);

  -- Sample performances (skip if any already exist for this tenant)
  SELECT COUNT(*) INTO l_perf_count FROM nxs_performances WHERE tenant_id = l_tenant_id;
  IF l_perf_count = 0 THEN
    INSERT INTO nxs_performances (tenant_id, venue_id, title, title_en, slug,
       performance_date, director, genre, age_limit, ticket_status)
    VALUES (l_tenant_id, l_venue_main, 'Hamlet', 'Hamlet', 'hamlet',
       SYSTIMESTAMP + INTERVAL '7' DAY, 'Kovács István', 'Tragédia', 14, 'available');

    INSERT INTO nxs_performances (tenant_id, venue_id, title, title_en, slug,
       performance_date, director, genre, age_limit, ticket_status)
    VALUES (l_tenant_id, l_venue_studio, 'Az ember tragédiája', 'Tragedy of Man', 'az-ember-tragediaja',
       SYSTIMESTAMP + INTERVAL '14' DAY, 'Nagy Andrea', 'Drámai költemény', 12, 'available');

    INSERT INTO nxs_performances (tenant_id, venue_id, title, title_en, slug,
       performance_date, director, genre, age_limit, ticket_status)
    VALUES (l_tenant_id, l_venue_main, 'A tanú', 'The Witness', 'a-tanu',
       SYSTIMESTAMP + INTERVAL '21' DAY, 'Tóth Béla', 'Vígjáték', 16, 'available');
  END IF;

  COMMIT;

  DECLARE
    l_v NUMBER; l_r NUMBER; l_p NUMBER;
  BEGIN
    SELECT COUNT(*) INTO l_v FROM nxs_venues WHERE tenant_id = l_tenant_id;
    SELECT COUNT(*) INTO l_r FROM nxs_assignment_roles WHERE tenant_id = l_tenant_id;
    SELECT COUNT(*) INTO l_p FROM nxs_performances WHERE tenant_id = l_tenant_id;
    DBMS_OUTPUT.PUT_LINE('Theatre demo seed: tenant=' || l_tenant_id
      || ', venues=' || l_v || ', roles=' || l_r || ', performances=' || l_p);
  END;
END;
/
EXIT;
