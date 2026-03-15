-- Data migration script (NOT NEEDED FOR FRESH SYSTEMS)
-- This script is provided for reference only
-- IMPORTANT: Skip this script if you're setting up a fresh system

-- NOTE: This script would only be used if migrating from an existing CENTRAL schema
-- with existing data to the new LIB/LIB_LOG schema structure

-- For fresh installations, data will be created directly in the LIB schema
-- and audit logs will be automatically populated by triggers

-- If you ever need to migrate existing data in the future, uncomment below:

/*
-- Prompt for container name
ACCEPT container_name CHAR PROMPT 'Enter PDB/Container name (or press Enter if not using CDB/PDB): '

-- Set container context (only if container name is provided)
ALTER SESSION SET CONTAINER = &container_name;

-- Copy data from CENTRAL.lib_users to LIB.lib_users
INSERT INTO LIB.lib_users (
    email_address, password, first_name, middle_name, last_name, 
    is_user_active, is_mfa_active
)
SELECT 
    email_address, password, first_name, middle_name, last_name, 
    is_user_active, is_mfa_active
FROM CENTRAL.lib_users;

COMMIT;

-- After successful data migration, you can drop the tables from CENTRAL:
-- DROP TABLE CENTRAL.lib_users;
-- DROP TABLE CENTRAL.lib_users_log;
*/
