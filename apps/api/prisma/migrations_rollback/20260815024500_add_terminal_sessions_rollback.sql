-- Rollback for 20260815024500_add_terminal_sessions
ALTER TABLE "terminal_sessions" DROP CONSTRAINT IF EXISTS "terminal_sessions_serviceId_fkey";
DROP TABLE IF EXISTS "terminal_sessions";
