BEGIN;

LOCK TABLE "Event", "_EventToEventSeries" IN ACCESS EXCLUSIVE MODE;

UPDATE "Event"
SET
    "startsAt" = ("startDate" + TIME '00:00') AT TIME ZONE 'America/Toronto',
    "endsAt" = (COALESCE("endDate", "startDate") + TIME '23:59') AT TIME ZONE 'America/Toronto'
WHERE "startDate" IS NOT NULL;

ALTER TABLE "Event" DROP COLUMN "startDate", DROP COLUMN "endDate";

ALTER TABLE "Event" ADD COLUMN "seriesId" UUID;

-- The scalar subquery aborts the migration if an event has multiple series.
UPDATE "Event" AS event
SET "seriesId" = (
    SELECT link."B" FROM "_EventToEventSeries" AS link WHERE link."A" = event."notionId"
);

ALTER TABLE "Event" ADD CONSTRAINT "Event_seriesId_fkey"
    FOREIGN KEY ("seriesId") REFERENCES "EventSeries"("notionId") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Event_seriesId_idx" ON "Event"("seriesId");
DROP TABLE "_EventToEventSeries";

COMMIT;
