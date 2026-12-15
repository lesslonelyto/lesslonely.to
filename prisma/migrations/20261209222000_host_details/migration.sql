ALTER TABLE "Host"
ADD COLUMN "description" TEXT NOT NULL DEFAULT '',
ADD COLUMN "instagramUrl" TEXT,
ADD COLUMN "lumaCalendarUrl" TEXT,
ADD COLUMN "websiteUrl" TEXT,
ADD COLUMN "displayPictureUrls" TEXT[] DEFAULT ARRAY[]::TEXT[];
