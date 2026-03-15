-- Grant EXECUTE permissions on workspace schema packages to LIB schema
-- This allows LIB schema to use workspace_schema.lib_crypto_pkg for password hashing
-- Run this script as SYS user

-- Container context is handled by the calling script
-- The session will already be set to the correct container

-- NOTE: This script runs during migration phase, but packages are created later
-- We use PL/SQL block to gracefully handle missing packages during fresh install

BEGIN
    -- Grant EXECUTE on lib_crypto_pkg to LIB schema
    BEGIN
        EXECUTE IMMEDIATE 'GRANT EXECUTE ON &workspace_schema..lib_crypto_pkg TO LIB';
        DBMS_OUTPUT.PUT_LINE('Granted EXECUTE on &workspace_schema..lib_crypto_pkg to LIB');
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLCODE = -4042 THEN
                DBMS_OUTPUT.PUT_LINE('Package &workspace_schema..lib_crypto_pkg does not exist yet (will be created later)');
            ELSE
                RAISE;
            END IF;
    END;

    -- Grant EXECUTE on lib_authentication_pkg to LIB schema (if needed)
    BEGIN
        EXECUTE IMMEDIATE 'GRANT EXECUTE ON &workspace_schema..lib_authentication_pkg TO LIB';
        DBMS_OUTPUT.PUT_LINE('Granted EXECUTE on &workspace_schema..lib_authentication_pkg to LIB');
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLCODE = -4042 THEN
                DBMS_OUTPUT.PUT_LINE('Package &workspace_schema..lib_authentication_pkg does not exist yet (will be created later)');
            ELSE
                RAISE;
            END IF;
    END;

    -- Grant EXECUTE on lib_mfa_pkg to LIB schema (if needed)
    BEGIN
        EXECUTE IMMEDIATE 'GRANT EXECUTE ON &workspace_schema..lib_mfa_pkg TO LIB';
        DBMS_OUTPUT.PUT_LINE('Granted EXECUTE on &workspace_schema..lib_mfa_pkg to LIB');
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLCODE = -4042 THEN
                DBMS_OUTPUT.PUT_LINE('Package &workspace_schema..lib_mfa_pkg does not exist yet (will be created later)');
            ELSE
                RAISE;
            END IF;
    END;

    COMMIT;
END;
/

PROMPT Checked EXECUTE permissions on &workspace_schema packages to LIB schema
