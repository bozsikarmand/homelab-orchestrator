-- Rollback for 20260815023000_add_support_tickets
ALTER TABLE "support_comments" DROP CONSTRAINT IF EXISTS "support_comments_authorId_fkey";
ALTER TABLE "support_comments" DROP CONSTRAINT IF EXISTS "support_comments_ticketId_fkey";
ALTER TABLE "support_tickets" DROP CONSTRAINT IF EXISTS "support_tickets_requesterId_fkey";
ALTER TABLE "support_tickets" DROP CONSTRAINT IF EXISTS "support_tickets_orgId_fkey";
DROP TABLE IF EXISTS "support_comments";
DROP TABLE IF EXISTS "support_tickets";
DROP TYPE IF EXISTS "SupportTicketPriority";
DROP TYPE IF EXISTS "SupportTicketStatus";
-- Note: enum values cannot be removed in PostgreSQL; AuditAction values remain.
