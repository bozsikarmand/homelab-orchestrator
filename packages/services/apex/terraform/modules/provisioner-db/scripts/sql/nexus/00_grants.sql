-- Nexus: cross-schema grants required before domain tables are created.
-- NXS needs REFERENCES on LIB tables (lib_users, lib_tenants) so its
-- domain tables can FK to them. Runs as SYSDBA.

ALTER SESSION SET CONTAINER = FREEPDB1;

GRANT REFERENCES ON LIB.lib_users    TO NXS;
GRANT REFERENCES ON LIB.lib_tenants  TO NXS;
GRANT REFERENCES ON LIB.lib_modules  TO NXS;

COMMIT;

PROMPT Nexus: cross-schema grants ready (LIB -> NXS)
EXIT;
