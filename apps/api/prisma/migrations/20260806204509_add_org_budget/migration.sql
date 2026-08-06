-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "budgetCurrency" TEXT,
ADD COLUMN     "monthlyBudget" DECIMAL(10,2);
