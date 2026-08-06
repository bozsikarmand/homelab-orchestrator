-- CreateTable
CREATE TABLE "user_dashboard_widgets" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "user_dashboard_widgets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_dashboard_widgets_userId_idx" ON "user_dashboard_widgets"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "user_dashboard_widgets_userId_type_key" ON "user_dashboard_widgets"("userId", "type");

-- AddForeignKey
ALTER TABLE "user_dashboard_widgets" ADD CONSTRAINT "user_dashboard_widgets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
