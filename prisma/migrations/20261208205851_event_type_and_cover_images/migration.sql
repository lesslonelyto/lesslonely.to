-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "coverImageUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "type" TEXT;
