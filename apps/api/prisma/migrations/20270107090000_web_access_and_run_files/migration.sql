-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "webAllowedDomains" TEXT[],
ADD COLUMN     "webBlockedDomains" TEXT[];

-- CreateTable
CREATE TABLE "RunFile" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RunFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RunFile_runId_idx" ON "RunFile"("runId");

-- AddForeignKey
ALTER TABLE "RunFile" ADD CONSTRAINT "RunFile_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

