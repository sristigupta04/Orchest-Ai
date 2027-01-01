-- AlterTable
ALTER TABLE "ToolDefinition" ADD COLUMN "maxPerHour" INTEGER;
ALTER TABLE "WorkspaceToolPolicy" ADD COLUMN "maxPerHour" INTEGER;
ALTER TABLE "ToolExecution" ADD COLUMN "errorCode" TEXT, ADD COLUMN "toolVersion" TEXT;

-- The new index also covers lookups by tool name alone.
DROP INDEX "ToolExecution_toolName_idx";
CREATE INDEX "ToolExecution_toolName_startedAt_idx" ON "ToolExecution"("toolName", "startedAt");
