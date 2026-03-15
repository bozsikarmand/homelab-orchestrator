-- Create triggers for automatic logging
-- Run this script as SYS user

-- Container context is handled by the calling script
-- The session will already be set to the correct container

-- Create trigger for lib_users table to log all DML operations
CREATE OR REPLACE TRIGGER LIB.trg_lib_users_audit
    AFTER INSERT OR UPDATE OR DELETE ON LIB.lib_users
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
            'email_address' VALUE :OLD.email_address,
            'first_name' VALUE :OLD.first_name,
            'middle_name' VALUE :OLD.middle_name,
            'last_name' VALUE :OLD.last_name,
            'is_user_active' VALUE CASE WHEN :OLD.is_user_active IS NULL THEN NULL WHEN :OLD.is_user_active THEN 'true' ELSE 'false' END,
            'is_mfa_active' VALUE CASE WHEN :OLD.is_mfa_active IS NULL THEN NULL WHEN :OLD.is_mfa_active THEN 'true' ELSE 'false' END
        );
    END IF;

    -- Build JSON representation for new values (INSERT and UPDATE)
    IF INSERTING OR UPDATING THEN
        v_new_values := JSON_OBJECT(
            'id' VALUE :NEW.id,
            'email_address' VALUE :NEW.email_address,
            'first_name' VALUE :NEW.first_name,
            'middle_name' VALUE :NEW.middle_name,
            'last_name' VALUE :NEW.last_name,
            'is_user_active' VALUE CASE WHEN :NEW.is_user_active IS NULL THEN NULL WHEN :NEW.is_user_active THEN 'true' ELSE 'false' END,
            'is_mfa_active' VALUE CASE WHEN :NEW.is_mfa_active IS NULL THEN NULL WHEN :NEW.is_mfa_active THEN 'true' ELSE 'false' END
        );
    END IF;
    
    -- Insert audit record
    INSERT INTO LIB_LOG.lib_users_log (
        operation_type,
        operation_timestamp,
        operation_user,
        id,
        email_address,
        first_name,
        middle_name,
        last_name,
        is_user_active,
        is_mfa_active,
        old_values,
        new_values
    ) VALUES (
        v_operation,
        SYSTIMESTAMP,
        USER,
        COALESCE(:NEW.id, :OLD.id),
        COALESCE(:NEW.email_address, :OLD.email_address),
        COALESCE(:NEW.first_name, :OLD.first_name),
        COALESCE(:NEW.middle_name, :OLD.middle_name),
        COALESCE(:NEW.last_name, :OLD.last_name),
        COALESCE(:NEW.is_user_active, :OLD.is_user_active),
        COALESCE(:NEW.is_mfa_active, :OLD.is_mfa_active),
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
ALTER TRIGGER LIB.trg_lib_users_audit ENABLE;

COMMIT;
