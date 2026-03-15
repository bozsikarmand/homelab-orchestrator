-- Create audit trigger for lib_themes table
-- Description: Automatically logs all DML operations on lib_themes table
-- Created: 2025-10-23
-- Schema: LIB

PROMPT ======================================
PROMPT Creating audit trigger for lib_themes table
PROMPT ======================================

-- Create trigger for lib_themes table to log all DML operations
CREATE OR REPLACE TRIGGER LIB.trg_lib_themes_audit
    AFTER INSERT OR UPDATE OR DELETE ON LIB.lib_themes
    FOR EACH ROW
DECLARE
    v_operation VARCHAR2(10);
    v_old_values CLOB;
    v_new_values CLOB;
BEGIN
    -- Determine the operation type
    IF INSERTING THEN
        v_operation := 'INSERT';
    ELSIF UPDATING THEN
        v_operation := 'UPDATE';
    ELSIF DELETING THEN
        v_operation := 'DELETE';
    END IF;

    -- Build JSON representation for old values (UPDATE and DELETE)
    IF UPDATING OR DELETING THEN
        v_old_values := JSON_OBJECT(
            'id' VALUE :OLD.id,
            'user_id' VALUE :OLD.user_id,
            'app_id' VALUE :OLD.app_id,
            'theme_id' VALUE :OLD.theme_id,
            'style' VALUE :OLD.style,
            'created_at' VALUE TO_CHAR(:OLD.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.FF3'),
            'updated_at' VALUE TO_CHAR(:OLD.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.FF3')
        );
    END IF;

    -- Build JSON representation for new values (INSERT and UPDATE)
    IF INSERTING OR UPDATING THEN
        v_new_values := JSON_OBJECT(
            'id' VALUE :NEW.id,
            'user_id' VALUE :NEW.user_id,
            'app_id' VALUE :NEW.app_id,
            'theme_id' VALUE :NEW.theme_id,
            'style' VALUE :NEW.style,
            'created_at' VALUE TO_CHAR(:NEW.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.FF3'),
            'updated_at' VALUE TO_CHAR(:NEW.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.FF3')
        );
    END IF;

    -- Insert audit record
    INSERT INTO LIB_LOG.lib_themes_log (
        operation_type,
        operation_timestamp,
        operation_user,
        id,
        user_id,
        app_id,
        theme_id,
        style,
        created_at,
        updated_at,
        old_values,
        new_values
    ) VALUES (
        v_operation,
        SYSTIMESTAMP,
        USER,
        COALESCE(:NEW.id, :OLD.id),
        COALESCE(:NEW.user_id, :OLD.user_id),
        COALESCE(:NEW.app_id, :OLD.app_id),
        COALESCE(:NEW.theme_id, :OLD.theme_id),
        COALESCE(:NEW.style, :OLD.style),
        COALESCE(:NEW.created_at, :OLD.created_at),
        COALESCE(:NEW.updated_at, :OLD.updated_at),
        v_old_values,
        v_new_values
    );

EXCEPTION
    WHEN OTHERS THEN
        -- Log audit errors to a simple table or ignore
        -- Don't prevent the main DML operation from completing
        NULL;
END;
/

-- Enable the trigger
ALTER TRIGGER LIB.trg_lib_themes_audit ENABLE;

PROMPT ✓ Audit trigger created and enabled successfully
PROMPT ======================================
