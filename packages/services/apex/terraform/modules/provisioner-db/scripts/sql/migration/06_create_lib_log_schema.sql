-- Create LIB_LOG schema (run as SYS)
-- This script creates the LIB_LOG user/schema for audit/log tables

-- Set container context is handled by the calling script
-- The session will already be set to the correct container

-- Create the LIB_LOG user (password provided securely via substitution variable).
-- Same double-quote requirement as 01_create_lib_schema.sql — see that file
-- for the full explanation. TL;DR: orchestrator-generated passwords contain
-- - and _ which are illegal in Oracle's unquoted CREATE USER syntax.
CREATE USER LIB_LOG IDENTIFIED BY "&lib_log_password";

-- Grant basic connection and resource privileges
GRANT CONNECT TO LIB_LOG;
GRANT RESOURCE TO LIB_LOG;
GRANT CREATE TABLE TO LIB_LOG;
GRANT CREATE SEQUENCE TO LIB_LOG;
GRANT CREATE PROCEDURE TO LIB_LOG;

-- Grant unlimited tablespace (or specify specific tablespace quota)
GRANT UNLIMITED TABLESPACE TO LIB_LOG;

-- Optional: If you want to grant additional privileges
-- GRANT CREATE VIEW TO LIB_LOG;
-- GRANT CREATE SYNONYM TO LIB_LOG;

COMMIT;
