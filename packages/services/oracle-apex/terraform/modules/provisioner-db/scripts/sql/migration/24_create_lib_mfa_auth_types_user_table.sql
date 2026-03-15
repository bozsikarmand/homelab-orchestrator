-- Migration script: Create lib_mfa_auth_types_user table
-- Description: Stores user preferences for MFA authentication methods and their order
-- Created: 2025-10-23
-- Schema: LIB

PROMPT ======================================
PROMPT Creating lib_mfa_auth_types_user table in LIB schema
PROMPT ======================================

-- Create the lib_mfa_auth_types_user table in LIB schema
CREATE TABLE LIB.lib_mfa_auth_types_user (
    id NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    setup_item_id NUMBER,
    auth_order NUMBER NOT NULL,
    user_id NUMBER NOT NULL,
    auth_type VARCHAR2(50) NOT NULL,
    is_enabled BOOLEAN DEFAULT TRUE NOT NULL,
    created_at TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT fk_lib_mfa_auth_user_id FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE,
    CONSTRAINT uk_lib_mfa_auth_user_type UNIQUE (user_id, auth_type),
    CONSTRAINT ck_lib_mfa_auth_type CHECK (auth_type IN ('TOTP', 'EMAIL', 'SMS', 'RECOVERY'))
);

-- Add comments
COMMENT ON TABLE LIB.lib_mfa_auth_types_user IS 'Stores user MFA method preferences and priority order';
COMMENT ON COLUMN LIB.lib_mfa_auth_types_user.id IS 'Primary key';
COMMENT ON COLUMN LIB.lib_mfa_auth_types_user.setup_item_id IS 'APEX page item ID for setup';
COMMENT ON COLUMN LIB.lib_mfa_auth_types_user.auth_order IS 'Priority order (1=primary, 2=secondary, etc)';
COMMENT ON COLUMN LIB.lib_mfa_auth_types_user.user_id IS 'Reference to lib_users';
COMMENT ON COLUMN LIB.lib_mfa_auth_types_user.auth_type IS 'Authentication method type';
COMMENT ON COLUMN LIB.lib_mfa_auth_types_user.is_enabled IS 'Whether this method is currently enabled';
COMMENT ON COLUMN LIB.lib_mfa_auth_types_user.created_at IS 'Record creation timestamp';
COMMENT ON COLUMN LIB.lib_mfa_auth_types_user.updated_at IS 'Record last update timestamp';

-- Create indexes for performance
CREATE INDEX LIB.idx_lib_mfa_auth_user_id ON LIB.lib_mfa_auth_types_user(user_id);
CREATE INDEX LIB.idx_lib_mfa_auth_order ON LIB.lib_mfa_auth_types_user(user_id, auth_order);

PROMPT ✓ lib_mfa_auth_types_user table created successfully
PROMPT ======================================
