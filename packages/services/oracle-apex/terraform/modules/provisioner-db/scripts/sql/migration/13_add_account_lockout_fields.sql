-- Add account lockout and session management fields to lib_users table
-- Run this script as SYS user

-- Container context is handled by the calling script

-- Add new columns for account lockout and security tracking
ALTER TABLE LIB.lib_users ADD (
    failed_login_count NUMBER DEFAULT 0 NOT NULL,
    account_locked_until TIMESTAMP WITH TIME ZONE,
    last_login_at TIMESTAMP WITH TIME ZONE,
    last_login_ip VARCHAR2(45),
    password_changed_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP,
    password_expires_at TIMESTAMP WITH TIME ZONE,
    force_password_change BOOLEAN DEFAULT FALSE
);

-- Add comments
COMMENT ON COLUMN LIB.lib_users.failed_login_count IS 'Number of consecutive failed login attempts';
COMMENT ON COLUMN LIB.lib_users.account_locked_until IS 'Account is locked until this timestamp (NULL = not locked)';
COMMENT ON COLUMN LIB.lib_users.last_login_at IS 'Timestamp of last successful login';
COMMENT ON COLUMN LIB.lib_users.last_login_ip IS 'IP address of last successful login';
COMMENT ON COLUMN LIB.lib_users.password_changed_at IS 'When password was last changed';
COMMENT ON COLUMN LIB.lib_users.password_expires_at IS 'When password expires (NULL = never expires)';
COMMENT ON COLUMN LIB.lib_users.force_password_change IS 'User must change password on next login';

-- Create index for account lockout queries
CREATE INDEX LIB.idx_lib_users_locked ON LIB.lib_users(account_locked_until);

-- Create index for password expiry queries
CREATE INDEX LIB.idx_lib_users_pwd_expiry ON LIB.lib_users(password_expires_at);

PROMPT Added account lockout and session management fields to lib_users;

COMMIT;
