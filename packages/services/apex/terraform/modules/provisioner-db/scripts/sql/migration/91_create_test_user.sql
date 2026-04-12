-- Create test user for development/testing
-- This script runs AFTER packages are loaded (90+ prefix)
--
-- Test user credentials:
--   Email: test@example.com
--   Password: Test123!
--
-- IMPORTANT: Remove or disable this user in production!

SET SERVEROUTPUT ON

-- Runs as SYSDBA so all object references must be schema-qualified.
-- The &workspace_schema substitution variable (e.g. CENTRAL) is set by
-- the migration wrapper that invokes this script.

DECLARE
    v_user_exists NUMBER;
    v_hashed_password VARCHAR2(4000);
    v_test_email VARCHAR2(320) := 'test@example.com';
    v_test_password VARCHAR2(100) := 'Test123!';
BEGIN
    -- Check if user already exists (LIB_USERS lives in the LIB schema)
    SELECT COUNT(*) INTO v_user_exists
    FROM LIB.lib_users
    WHERE LOWER(email_address) = LOWER(v_test_email);

    IF v_user_exists > 0 THEN
        DBMS_OUTPUT.PUT_LINE('Test user already exists: ' || v_test_email);
    ELSE
        -- Hash password using lib_crypto_pkg (package lives in workspace schema)
        BEGIN
            v_hashed_password := &workspace_schema..lib_crypto_pkg.hash(p_password => v_test_password);

            -- Insert test user
            INSERT INTO LIB.lib_users (
                email_address,
                password,
                first_name,
                last_name,
                is_user_active,
                is_mfa_active
            ) VALUES (
                LOWER(v_test_email),
                v_hashed_password,
                'Test',
                'User',
                1,
                0
            );

            COMMIT;
            DBMS_OUTPUT.PUT_LINE('Test user created successfully!');
            DBMS_OUTPUT.PUT_LINE('  Email: ' || v_test_email);
            DBMS_OUTPUT.PUT_LINE('  Password: ' || v_test_password);
            DBMS_OUTPUT.PUT_LINE('');
            DBMS_OUTPUT.PUT_LINE('WARNING: Remove this user in production!');

        EXCEPTION
            WHEN OTHERS THEN
                DBMS_OUTPUT.PUT_LINE('Error creating test user: ' || SQLERRM);
                DBMS_OUTPUT.PUT_LINE('Note: lib_crypto_pkg.hash requires Java classes to be loaded');
                ROLLBACK;
        END;
    END IF;
END;
/
