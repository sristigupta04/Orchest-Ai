-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "auditRetentionDays" INTEGER,
ADD COLUMN     "runRetentionDays" INTEGER;

-- CreateTable
CREATE TABLE "UsageLimit" (
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "tokenLimit" INTEGER,
    "costLimitUsd" DOUBLE PRECISION,

    CONSTRAINT "UsageLimit_pkey" PRIMARY KEY ("workspaceId","kind","target")
);

-- AddForeignKey
ALTER TABLE "UsageLimit" ADD CONSTRAINT "UsageLimit_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

