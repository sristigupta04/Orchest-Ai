-- Slice 1: per-user AI provider connections and run token/step limits.
-- Slice 2: GitHub connection, selected repository and OAuth state.

ALTER TABLE "AgentRun"
  ADD COLUMN "maxSteps" INTEGER NOT NULL DEFAULT 20,
  ADD COLUMN "maxTokens" INTEGER NOT NULL DEFAULT 200000,
  ADD COLUMN "tokensUsed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "finishReason" TEXT;

CREATE TABLE "AiProviderConnection" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "label" TEXT NOT NULL DEFAULT '',
  "baseUrl" TEXT,
  "apiKeyCiphertext" TEXT NOT NULL,
  "apiKeyLast4" TEXT NOT NULL,
  "defaultModel" TEXT,
  "status" TEXT NOT NULL DEFAULT 'untested',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiProviderConnection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AiProviderConnection_userId_provider_key" ON "AiProviderConnection"("userId", "provider");
CREATE INDEX "AiProviderConnection_userId_idx" ON "AiProviderConnection"("userId");
ALTER TABLE "AiProviderConnection" ADD CONSTRAINT "AiProviderConnection_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "GitHubConnection" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "installationId" TEXT NOT NULL,
  "installationAccountLogin" TEXT NOT NULL,
  "accessTokenCiphertext" TEXT,
  "refreshTokenCiphertext" TEXT,
  "accessTokenExpiresAt" TIMESTAMP(3),
  "refreshTokenExpiresAt" TIMESTAMP(3),
  "needsReconnect" BOOLEAN NOT NULL DEFAULT false,
  "tokenVersion" INTEGER NOT NULL DEFAULT 0,
  "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GitHubConnection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GitHubConnection_userId_key" ON "GitHubConnection"("userId");
ALTER TABLE "GitHubConnection" ADD CONSTRAINT "GitHubConnection_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "GitHubRepoSelection" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "installationId" TEXT NOT NULL,
  "repoId" TEXT NOT NULL,
  "repoFullName" TEXT NOT NULL,
  "defaultBranch" TEXT NOT NULL DEFAULT 'main',
  "selectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GitHubRepoSelection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GitHubRepoSelection_userId_key" ON "GitHubRepoSelection"("userId");
ALTER TABLE "GitHubRepoSelection" ADD CONSTRAINT "GitHubRepoSelection_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "GitHubOAuthState" (
  "id" TEXT NOT NULL,
  "stateHash" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "codeVerifierCiphertext" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "installationId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GitHubOAuthState_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GitHubOAuthState_stateHash_key" ON "GitHubOAuthState"("stateHash");
CREATE INDEX "GitHubOAuthState_userId_idx" ON "GitHubOAuthState"("userId");
CREATE INDEX "GitHubOAuthState_expiresAt_idx" ON "GitHubOAuthState"("expiresAt");
ALTER TABLE "GitHubOAuthState" ADD CONSTRAINT "GitHubOAuthState_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
