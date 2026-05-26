-- Nexus: Seed modules into lib_modules (3 Nexus-specific modules)
-- Run as SYSDBA in PDB (FREEPDB1)

ALTER SESSION SET CONTAINER = FREEPDB1;
ALTER SESSION SET CURRENT_SCHEMA = CENTRAL;
SET DEFINE OFF

MERGE INTO lib_modules m
USING (
    SELECT 'theatre'   AS name, 'Theatre'   AS display_name, 'Performance management, scheduling, hours tracking'             AS description, 'fa-theater-masks' AS icon, '#8B5CF6' AS primary_color FROM DUAL UNION ALL
    SELECT 'ambulance', 'Ambulance',  'Animal rescue volunteer coordination & transport',                                      'fa-ambulance',      '#EF4444' FROM DUAL UNION ALL
    SELECT 'invoicing', 'Invoicing',  'Invoice management, partners, hourly rates, NAV integration',                           'fa-file-invoice',   '#10B981' FROM DUAL
) s ON (m.name = s.name)
WHEN NOT MATCHED THEN
    INSERT (name, display_name, description, icon, primary_color)
    VALUES (s.name, s.display_name, s.description, s.icon, s.primary_color);

COMMIT;

PROMPT Nexus: 3 modules seeded into lib_modules
EXIT;
