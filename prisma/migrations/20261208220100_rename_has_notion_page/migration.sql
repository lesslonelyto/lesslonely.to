BEGIN;

ALTER TABLE "Event" RENAME COLUMN "active" TO "hasNotionPage";
ALTER TABLE "EventSeries" RENAME COLUMN "active" TO "hasNotionPage";
ALTER TABLE "Host" RENAME COLUMN "active" TO "hasNotionPage";

CREATE INDEX "Event_hasNotionPage_idx" ON "Event"("hasNotionPage");
CREATE INDEX "EventSeries_hasNotionPage_idx" ON "EventSeries"("hasNotionPage");
CREATE INDEX "Host_hasNotionPage_idx" ON "Host"("hasNotionPage");

COMMIT;
