-- Migration script: Create lib_themes table
-- Description: Stores user theme preferences for APEX applications
-- Created: 2025-10-23
-- Schema: LIB

PROMPT ======================================
PROMPT Creating lib_themes table in LIB schema
PROMPT ======================================

-- Create the lib_themes table in LIB schema
CREATE TABLE LIB.lib_themes (
    id NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id NUMBER NOT NULL,
    app_id NUMBER NOT NULL,
    theme_id NUMBER NOT NULL,
    style VARCHAR2(100),
    created_at TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT fk_lib_themes_user_id FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE,
    CONSTRAINT uk_lib_themes_user_app UNIQUE (user_id, app_id)
);

-- Add comments
COMMENT ON TABLE LIB.lib_themes IS 'Stores user theme preferences for APEX applications';
COMMENT ON COLUMN LIB.lib_themes.id IS 'Primary key';
COMMENT ON COLUMN LIB.lib_themes.user_id IS 'Reference to lib_users';
COMMENT ON COLUMN LIB.lib_themes.app_id IS 'APEX application ID';
COMMENT ON COLUMN LIB.lib_themes.theme_id IS 'APEX theme ID';
COMMENT ON COLUMN LIB.lib_themes.style IS 'Theme style/variant name';
COMMENT ON COLUMN LIB.lib_themes.created_at IS 'Record creation timestamp';
COMMENT ON COLUMN LIB.lib_themes.updated_at IS 'Record last update timestamp';

-- Create indexes for performance
CREATE INDEX LIB.idx_lib_themes_user_id ON LIB.lib_themes(user_id);
CREATE INDEX LIB.idx_lib_themes_app_id ON LIB.lib_themes(app_id);

PROMPT ✓ lib_themes table created successfully
PROMPT ======================================
