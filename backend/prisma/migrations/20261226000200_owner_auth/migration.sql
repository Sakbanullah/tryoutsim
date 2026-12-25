-- Owner admin credential and its server-side sessions (PO decision 2026-12-26, AUD-135). The learner cookie is a
-- separate mechanism (ADMIN vs participant): this table never stores a participant identity.

CREATE TABLE "owner_credential" (
    "id" TEXT COLLATE "C" NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL,

    CONSTRAINT "owner_credential_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "owner_credential_single_check" CHECK ("id" = 'owner')
);

CREATE TABLE "owner_session" (
    "tokenHash" TEXT COLLATE "C" NOT NULL,
    "ownerId" TEXT COLLATE "C" NOT NULL,
    "createdAt" TEXT NOT NULL,
    "expiresAt" TEXT NOT NULL,

    CONSTRAINT "owner_session_pkey" PRIMARY KEY ("tokenHash"),
    CONSTRAINT "owner_session_ownerId_fkey"
      FOREIGN KEY ("ownerId") REFERENCES "owner_credential"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "owner_session_expiresAt_idx" ON "owner_session" ("expiresAt");
