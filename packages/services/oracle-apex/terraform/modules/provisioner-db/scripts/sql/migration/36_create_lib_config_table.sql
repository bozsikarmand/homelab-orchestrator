-- Create LIB_CONFIG table for secure application configuration
-- Description: Stores application-level configuration values (e.g. encryption keys)
-- Keys are generated per-installation, never hardcoded in source code

-- Switch to PDB (required when connecting as SYSDBA via OS auth)
ALTER SESSION SET CONTAINER=&container_name;

PROMPT ======================================
PROMPT Creating LIB_CONFIG table
PROMPT ======================================

SET SERVEROUTPUT ON SIZE UNLIMITED

-- Create config table in LIB schema
BEGIN
    EXECUTE IMMEDIATE '
        CREATE TABLE LIB.LIB_CONFIG (
            config_key VARCHAR2(100) NOT NULL
            , config_value VARCHAR2(4000) NOT NULL
            , description VARCHAR2(500)
            , created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
            , updated_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
            , CONSTRAINT lib_config_pk PRIMARY KEY (config_key)
        )
    ';
    DBMS_OUTPUT.PUT_LINE('Created LIB.LIB_CONFIG table');
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE = -955 THEN
            DBMS_OUTPUT.PUT_LINE('LIB_CONFIG table already exists - skipping');
        ELSE
            RAISE;
        END IF;
END;
/

-- Generate and insert a cryptographically random MFA encryption key (32 bytes = 64 hex chars)
DECLARE
    v_key_exists NUMBER;
    v_random_key VARCHAR2(64);
BEGIN
    SELECT COUNT(*) INTO v_key_exists
    FROM LIB.LIB_CONFIG
    WHERE config_key = 'MFA_ENCRYPTION_KEY';

    IF v_key_exists = 0 THEN
        -- Generate 32 random bytes, convert to hex string (64 chars)
        v_random_key := RAWTOHEX(DBMS_CRYPTO.RANDOMBYTES(32));

        INSERT INTO LIB.LIB_CONFIG (config_key, config_value, description)
        VALUES (
            'MFA_ENCRYPTION_KEY'
            , v_random_key
            , 'Encryption key for TOTP authenticator secrets. Auto-generated per installation. DO NOT change after MFA is in use.'
        );

        DBMS_OUTPUT.PUT_LINE('Generated random MFA encryption key');
    ELSE
        DBMS_OUTPUT.PUT_LINE('MFA encryption key already exists - skipping');
    END IF;
END;
/

-- Grant SELECT to workspace schema (for reading config)
GRANT SELECT ON LIB.LIB_CONFIG TO &workspace_schema;

-- Create synonym in workspace schema
CREATE OR REPLACE SYNONYM &workspace_schema..LIB_CONFIG FOR LIB.LIB_CONFIG;

PROMPT LIB_CONFIG table created and MFA key generated
PROMPT ======================================

COMMIT;
