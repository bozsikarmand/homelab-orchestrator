-- Create LIB schema (run as SYS)
-- This script creates the LIB user/schema with necessary privileges

-- Set container context is handled by the calling script
-- The session will already be set to the correct container

-- Create the LIB user (password provided securely via substitution variable).
-- Double-quotes around the substitution are REQUIRED — Oracle's unquoted
-- password syntax only allows letters, digits, and $ # _, but the orchestrator
-- generates base64url passwords that contain - and _, which are illegal
-- unquoted. Without the quotes the CREATE USER fails with ORA-00922 and the
-- WHENEVER SQLERROR CONTINUE in the migration wrapper silently swallows it,
-- so the install pipeline reports success but the LIB user is missing.
CREATE USER LIB IDENTIFIED BY "&lib_password";

-- Grant basic connection and resource privileges
GRANT CONNECT TO LIB;
GRANT RESOURCE TO LIB;
GRANT CREATE TABLE TO LIB;
GRANT CREATE SEQUENCE TO LIB;
GRANT CREATE PROCEDURE TO LIB;

-- Grant unlimited tablespace (or specify specific tablespace quota)
GRANT UNLIMITED TABLESPACE TO LIB;

-- Optional: If you want to grant additional privileges
-- GRANT CREATE VIEW TO LIB;
-- GRANT CREATE SYNONYM TO LIB;

COMMIT;
