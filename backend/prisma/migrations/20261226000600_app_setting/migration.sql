-- Backup settings (AUD-21, DEPLOYMENT_AND_BACKUP §2.3): folder and retention are user-visible settings, not
-- environment constants, so the settings screen can change them without a restart.

CREATE TABLE "app_setting" (
    "key" TEXT COLLATE "C" NOT NULL,
    "valueJson" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL,

    CONSTRAINT "app_setting_pkey" PRIMARY KEY ("key")
);
