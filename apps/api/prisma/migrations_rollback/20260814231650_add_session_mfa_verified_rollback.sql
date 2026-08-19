-- Rollback for 20260814231650_add_session_mfa_verified
ALTER TABLE "Session" DROP COLUMN IF EXISTS "mfaVerified";
