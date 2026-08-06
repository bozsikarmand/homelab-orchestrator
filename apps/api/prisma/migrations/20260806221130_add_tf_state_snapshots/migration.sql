-- CreateTable
CREATE TABLE "tf_state_snapshots" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "stateJson" TEXT NOT NULL,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "lockedAt" TIMESTAMP(3),
    "lockedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tf_state_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tf_state_snapshots_serviceId_idx" ON "tf_state_snapshots"("serviceId");

-- AddForeignKey
ALTER TABLE "tf_state_snapshots" ADD CONSTRAINT "tf_state_snapshots_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;
