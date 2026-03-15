-- Migration script: Create lib_recovery_codes table
-- Description: Stores backup recovery codes for MFA
-- Created: 2025-10-23
-- Schema: LIB

PROMPT ======================================
PROMPT Creating lib_recovery_codes table in LIB schema
PROMPT ======================================

-- Create the lib_recovery_codes table in LIB schema
CREATE TABLE LIB.lib_recovery_codes (
    id NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code VARCHAR2(100) NOT NULL,
    is_active BOOLEAN DEFAULT TRUE NOT NULL,
    number_of_tries NUMBER DEFAULT 0 NOT NULL,
    max_tries NUMBER DEFAULT 1 NOT NULL,
    creation_date TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    use_date TIMESTAMP,
    user_id NUMBER NOT NULL,
    CONSTRAINT fk_lib_recovery_codes_user_id FOREIGN KEY (user_id)
        REFERENCES LIB.lib_users(id) ON DELETE CASCADE
);

-- Add comments
COMMENT ON TABLE LIB.lib_recovery_codes IS 'Stores one-time recovery codes for MFA bypass';
COMMENT ON COLUMN LIB.lib_recovery_codes.id IS 'Primary key';
COMMENT ON COLUMN LIB.lib_recovery_codes.code IS 'Hashed recovery code (store hashed, not plain text)';
COMMENT ON COLUMN LIB.lib_recovery_codes.is_active IS 'Whether code is still valid';
COMMENT ON COLUMN LIB.lib_recovery_codes.number_of_tries IS 'Number of use attempts';
COMMENT ON COLUMN LIB.lib_recovery_codes.max_tries IS 'Maximum allowed attempts (typically 1)';
COMMENT ON COLUMN LIB.lib_recovery_codes.creation_date IS 'When code was generated';
COMMENT ON COLUMN LIB.lib_recovery_codes.use_date IS 'When code was successfully used';
COMMENT ON COLUMN LIB.lib_recovery_codes.user_id IS 'Reference to lib_users';

-- Create indexes for performance
CREATE INDEX LIB.idx_lib_recovery_codes_user_id ON LIB.lib_recovery_codes(user_id);
CREATE INDEX LIB.idx_lib_recovery_codes_active ON LIB.lib_recovery_codes(is_active, user_id);

PROMPT ✓ lib_recovery_codes table created successfully
PROMPT ======================================
