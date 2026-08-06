-- CreateTable
CREATE TABLE "git_build_statuses" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "branch" TEXT,
    "status" TEXT NOT NULL,
    "logUrl" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "git_build_statuses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "git_build_statuses_serviceId_idx" ON "git_build_statuses"("serviceId");

-- CreateIndex
CREATE INDEX "git_build_statuses_status_idx" ON "git_build_statuses"("status");

-- AddForeignKey
ALTER TABLE "git_build_statuses" ADD CONSTRAINT "git_build_statuses_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;
