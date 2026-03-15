-- Migration script: Create lib_session_events table
-- Description: Stores user activity events within sessions
-- Created: 2025-10-23
-- Schema: LIB

PROMPT ======================================
PROMPT Creating lib_session_events table in LIB schema
PROMPT ======================================

-- Create the lib_session_events table in LIB schema
CREATE TABLE LIB.lib_session_events (
    id NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id NUMBER NOT NULL,
    page VARCHAR2(500),
    action VARCHAR2(200),
    details CLOB,
    creation_time TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT fk_lib_session_events_session FOREIGN KEY (session_id)
        REFERENCES LIB.lib_session(id) ON DELETE CASCADE
);

-- Add comments
COMMENT ON TABLE LIB.lib_session_events IS 'Stores user activity events during sessions';
COMMENT ON COLUMN LIB.lib_session_events.id IS 'Primary key';
COMMENT ON COLUMN LIB.lib_session_events.session_id IS 'Reference to lib_session';
COMMENT ON COLUMN LIB.lib_session_events.page IS 'Page or URL where event occurred';
COMMENT ON COLUMN LIB.lib_session_events.action IS 'Action performed (VIEW, CLICK, SUBMIT, etc)';
COMMENT ON COLUMN LIB.lib_session_events.details IS 'JSON or text details about the event';
COMMENT ON COLUMN LIB.lib_session_events.creation_time IS 'Event timestamp';

-- Create indexes for performance
CREATE INDEX LIB.idx_lib_session_events_session ON LIB.lib_session_events(session_id, creation_time);
CREATE INDEX LIB.idx_lib_session_events_time ON LIB.lib_session_events(creation_time);
CREATE INDEX LIB.idx_lib_session_events_action ON LIB.lib_session_events(action);

PROMPT ✓ lib_session_events table created successfully
PROMPT ======================================
