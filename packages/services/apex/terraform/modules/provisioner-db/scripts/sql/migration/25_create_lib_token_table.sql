-- Migration script: Create lib_token table
-- Description: Stores temporary tokens for email/SMS MFA and password reset
-- Created: 2025-10-23
-- Schema: LIB

PROMPT ======================================
PROMPT Creating lib_token table in LIB schema
PROMPT ======================================

-- Create the lib_token table in LIB schema
CREATE TABLE LIB.lib_token (
    id NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token VARCHAR2(500) NOT NULL,
    action VARCHAR2(100) NOT NULL,
    is_active BOOLEAN DEFAULT TRUE NOT NULL,
    number_of_tries NUMBER DEFAULT 0 NOT NULL,
    max_tries NUMBER DEFAULT 3 NOT NULL,
    expires_on TIMESTAMP NOT NULL,
    user_id NUMBER NOT NULL,
    created_at TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    used_at TIMESTAMP,
    CONSTRAINT fk_lib_token_user_id FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE,
    CONSTRAINT ck_lib_token_action CHECK (action IN ('EMAIL_MFA', 'SMS_MFA', 'PASSWORD_RESET', 'EMAIL_VERIFY'))
);

-- Add comments
COMMENT ON TABLE LIB.lib_token IS 'Stores temporary tokens for MFA and password reset operations';
COMMENT ON COLUMN LIB.lib_token.id IS 'Primary key';
COMMENT ON COLUMN LIB.lib_token.token IS 'Token hash (store hashed, not plain text)';
COMMENT ON COLUMN LIB.lib_token.action IS 'Purpose of the token';
COMMENT ON COLUMN LIB.lib_token.is_active IS 'Whether token is still valid';
COMMENT ON COLUMN LIB.lib_token.number_of_tries IS 'Number of validation attempts';
COMMENT ON COLUMN LIB.lib_token.max_tries IS 'Maximum allowed validation attempts';
COMMENT ON COLUMN LIB.lib_token.expires_on IS 'Token expiration timestamp';
COMMENT ON COLUMN LIB.lib_token.user_id IS 'Reference to lib_users';
COMMENT ON COLUMN LIB.lib_token.created_at IS 'Record creation timestamp';
COMMENT ON COLUMN LIB.lib_token.used_at IS 'When token was successfully used';

-- Create indexes for performance
CREATE INDEX LIB.idx_lib_token_user_id ON LIB.lib_token(user_id);
CREATE INDEX LIB.idx_lib_token_active ON LIB.lib_token(is_active, expires_on);
CREATE INDEX LIB.idx_lib_token_expires ON LIB.lib_token(expires_on);

PROMPT ✓ lib_token table created successfully
PROMPT ======================================
