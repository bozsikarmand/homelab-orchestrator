-- Create NXS and NXS_LOG schemas (run as SYS)
-- NXS holds Nexus domain tables (venues, performances, hours, etc.)
-- NXS_LOG holds audit triggers / log tables for Nexus domain changes.
--
-- Double-quotes around the &password substitution are REQUIRED —
-- base64url passwords contain - and _ which are illegal unquoted.

PROMPT ======================================
PROMPT Creating NXS schema
PROMPT ======================================

CREATE USER NXS IDENTIFIED BY "&nxs_password";
GRANT CONNECT TO NXS;
GRANT RESOURCE TO NXS;
GRANT CREATE TABLE TO NXS;
GRANT CREATE SEQUENCE TO NXS;
GRANT CREATE PROCEDURE TO NXS;
GRANT UNLIMITED TABLESPACE TO NXS;

PROMPT ======================================
PROMPT Creating NXS_LOG schema
PROMPT ======================================

CREATE USER NXS_LOG IDENTIFIED BY "&nxs_log_password";
GRANT CONNECT TO NXS_LOG;
GRANT RESOURCE TO NXS_LOG;
GRANT CREATE TABLE TO NXS_LOG;
GRANT CREATE SEQUENCE TO NXS_LOG;
GRANT CREATE PROCEDURE TO NXS_LOG;
GRANT UNLIMITED TABLESPACE TO NXS_LOG;

COMMIT;

PROMPT ✓ NXS and NXS_LOG schemas created
