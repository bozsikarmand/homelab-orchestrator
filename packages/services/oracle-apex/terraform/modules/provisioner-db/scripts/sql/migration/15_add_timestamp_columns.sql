-- Add timestamp columns to lib_users table
-- Run this script as SYS user or as a user with appropriate privileges

-- Container context is handled by the calling script
-- The session will already be set to the correct container

-- Add timestamp columns to lib_users table
ALTER TABLE LIB.lib_users ADD (
    created_date TIMESTAMP DEFAULT SYSTIMESTAMP,
    last_update_date TIMESTAMP DEFAULT SYSTIMESTAMP
);

COMMIT;
