-- AUD-107: inline SVG asset bundle on questions and their immutable versions.
-- Additive and nullable: existing asset-less questions keep their rows and hashes.

ALTER TABLE "question" ADD COLUMN "assetJson" TEXT;
ALTER TABLE "question_version" ADD COLUMN "assetJson" TEXT;
