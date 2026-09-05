-- Hot path: the jobs list endpoint filters by orgId and orders by
-- createdAt desc; the single-column indexes forced a filter+sort.
CREATE INDEX "jobs_orgId_createdAt_idx" ON "jobs"("orgId", "createdAt");
