-- Migration script: Update lib_user_sessions table to reference lib_session
-- Description: Modifies lib_user_sessions to properly link users to sessions
-- Created: 2025-10-23
-- Schema: LIB

PROMPT ======================================
PROMPT Updating lib_user_sessions table structure
PROMPT ======================================

-- Drop existing table if it exists and recreate with proper structure
BEGIN
    EXECUTE IMMEDIATE 'DROP TABLE LIB.lib_user_sessions CASCADE CONSTRAINTS';
    DBMS_OUTPUT.PUT_LINE('Dropped existing lib_user_sessions table');
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE != -942 THEN  -- ORA-00942: table or view does not exist
            RAISE;
        END IF;
END;
/

-- Create the lib_user_sessions table with correct structure
CREATE TABLE LIB.lib_user_sessions (
    id NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id NUMBER NOT NULL,
    session_id NUMBER NOT NULL,
    created_at TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT fk_lib_user_sessions_user FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE,
    CONSTRAINT fk_lib_user_sessions_session FOREIGN KEY (session_id)
        REFERENCES LIB.lib_session(id) ON DELETE CASCADE,
    CONSTRAINT uk_lib_user_sessions UNIQUE (user_id, session_id)
);

-- Add comments
COMMENT ON TABLE LIB.lib_user_sessions IS 'Links users to their sessions';
COMMENT ON COLUMN LIB.lib_user_sessions.id IS 'Primary key';
COMMENT ON COLUMN LIB.lib_user_sessions.user_id IS 'Reference to lib_users';
COMMENT ON COLUMN LIB.lib_user_sessions.session_id IS 'Reference to lib_session';
COMMENT ON COLUMN LIB.lib_user_sessions.created_at IS 'Link creation timestamp';

-- Create indexes for performance
CREATE INDEX LIB.idx_lib_user_sessions_user ON LIB.lib_user_sessions(user_id);
CREATE INDEX LIB.idx_lib_user_sessions_session ON LIB.lib_user_sessions(session_id);

PROMPT ✓ lib_user_sessions table updated successfully
PROMPT ======================================
