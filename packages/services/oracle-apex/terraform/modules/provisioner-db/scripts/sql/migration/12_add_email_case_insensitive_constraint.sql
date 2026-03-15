-- Add case-insensitive unique constraint on email_address
-- This prevents duplicate accounts with different case variations
-- Run this script as SYS user

-- Container context is handled by the calling script
-- The session will already be set to the correct container

-- Drop the existing unique constraint on email_address if it exists
DECLARE
    v_constraint_name VARCHAR2(128);
BEGIN
    -- Find the constraint name
    SELECT constraint_name INTO v_constraint_name
    FROM dba_constraints c
    WHERE c.owner = 'LIB'
      AND c.table_name = 'LIB_USERS'
      AND c.constraint_type = 'U'
      AND EXISTS (
          SELECT 1
          FROM dba_cons_columns cc
          WHERE cc.owner = c.owner
            AND cc.constraint_name = c.constraint_name
            AND cc.column_name = 'EMAIL_ADDRESS'
      )
      AND ROWNUM = 1;

    -- Drop the constraint
    EXECUTE IMMEDIATE 'ALTER TABLE LIB.lib_users DROP CONSTRAINT ' || v_constraint_name;
    DBMS_OUTPUT.PUT_LINE('Dropped existing UNIQUE constraint on email_address: ' || v_constraint_name);
EXCEPTION
    WHEN NO_DATA_FOUND THEN
        DBMS_OUTPUT.PUT_LINE('No existing UNIQUE constraint found on email_address');
    WHEN OTHERS THEN
        DBMS_OUTPUT.PUT_LINE('Error dropping constraint: ' || SQLERRM);
END;
/

-- Create function-based unique index for case-insensitive email
-- Prevents duplicate accounts like user@example.com and User@Example.com
-- Note: Function-based index is the constraint itself in Oracle
BEGIN
    EXECUTE IMMEDIATE 'CREATE UNIQUE INDEX LIB.idx_lib_users_email_lower ON LIB.lib_users(LOWER(email_address))';
    DBMS_OUTPUT.PUT_LINE('Created case-insensitive unique index on email_address');
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE = -955 THEN  -- ORA-00955: name is already used by an existing object
            DBMS_OUTPUT.PUT_LINE('Index already exists, skipping creation');
        ELSE
            RAISE;
        END IF;
END;
/

-- The function-based unique index itself enforces uniqueness on LOWER(email_address)
-- No additional constraint is needed
PROMPT Case-insensitive unique constraint enforced via function-based index;

COMMIT;
