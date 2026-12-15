BEGIN;

CREATE TABLE "EventCategory" (
    "notionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,

    CONSTRAINT "EventCategory_pkey" PRIMARY KEY ("notionId")
);

CREATE TABLE "_EventToEventCategory" (
    "A" UUID NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_EventToEventCategory_AB_pkey" PRIMARY KEY ("A", "B")
);

CREATE INDEX "_EventToEventCategory_B_index" ON "_EventToEventCategory"("B");

ALTER TABLE "_EventToEventCategory" ADD CONSTRAINT "_EventToEventCategory_A_fkey" FOREIGN KEY ("A") REFERENCES "Event"("notionId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_EventToEventCategory" ADD CONSTRAINT "_EventToEventCategory_B_fkey" FOREIGN KEY ("B") REFERENCES "EventCategory"("notionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Legacy arrays only have names. Keep their labels until the first successful sync.
INSERT INTO "EventCategory" ("notionId", "name", "color")
SELECT DISTINCT 'legacy:' || category, category, 'default'
FROM "Event" CROSS JOIN LATERAL unnest("categories") AS category
WHERE category IS NOT NULL;

INSERT INTO "_EventToEventCategory" ("A", "B")
SELECT DISTINCT "notionId", 'legacy:' || category
FROM "Event" CROSS JOIN LATERAL unnest("categories") AS category
WHERE category IS NOT NULL;

ALTER TABLE "Event" DROP COLUMN "categories";

COMMIT;
