-- Migration script: Create lib_authenticator table
-- Description: Stores TOTP authenticator secrets for users
-- Created: 2025-10-23
-- Schema: LIB

PROMPT ======================================
PROMPT Creating lib_authenticator table in LIB schema
PROMPT ======================================

-- Create the lib_authenticator table in LIB schema
CREATE TABLE LIB.lib_authenticator (
    id NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    secret VARCHAR2(100) NOT NULL,
    user_id NUMBER NOT NULL,
    created_at TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    is_active BOOLEAN DEFAULT TRUE NOT NULL,
    CONSTRAINT fk_lib_authenticator_user_id FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE,
    CONSTRAINT uk_lib_authenticator_user UNIQUE (user_id)
);

-- Add comments
COMMENT ON TABLE LIB.lib_authenticator IS 'Stores TOTP authenticator secrets for multi-factor authentication';
COMMENT ON COLUMN LIB.lib_authenticator.id IS 'Primary key';
COMMENT ON COLUMN LIB.lib_authenticator.secret IS 'Base32-encoded TOTP secret key';
COMMENT ON COLUMN LIB.lib_authenticator.user_id IS 'Reference to lib_users';
COMMENT ON COLUMN LIB.lib_authenticator.created_at IS 'Record creation timestamp';
COMMENT ON COLUMN LIB.lib_authenticator.updated_at IS 'Record last update timestamp';
COMMENT ON COLUMN LIB.lib_authenticator.is_active IS 'Whether authenticator is currently active';

-- Create indexes for performance
-- Note: user_id already has an index from UNIQUE constraint
CREATE INDEX LIB.idx_lib_authenticator_active ON LIB.lib_authenticator(is_active);

PROMPT ✓ lib_authenticator table created successfully
PROMPT ======================================
