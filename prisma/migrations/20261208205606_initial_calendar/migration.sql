-- CreateTable
CREATE TABLE "Event" (
    "notionId" UUID NOT NULL,
    "editedAt" TIMESTAMPTZ NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "url" TEXT,
    "categories" TEXT[],
    "place" JSONB,
    "priceMin" DECIMAL,
    "priceMax" DECIMAL,
    "startsAt" TIMESTAMPTZ,
    "endsAt" TIMESTAMPTZ,
    "startDate" DATE,
    "endDate" DATE,
    "timeZone" TEXT,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("notionId")
);

-- CreateTable
CREATE TABLE "EventSeries" (
    "notionId" UUID NOT NULL,
    "editedAt" TIMESTAMPTZ NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT NOT NULL,

    CONSTRAINT "EventSeries_pkey" PRIMARY KEY ("notionId")
);

-- CreateTable
CREATE TABLE "Host" (
    "notionId" UUID NOT NULL,
    "editedAt" TIMESTAMPTZ NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT NOT NULL,
    "type" TEXT,

    CONSTRAINT "Host_pkey" PRIMARY KEY ("notionId")
);

-- CreateTable
CREATE TABLE "_EventToEventSeries" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,

    CONSTRAINT "_EventToEventSeries_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_EventToHost" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,

    CONSTRAINT "_EventToHost_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_EventSeriesToHost" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,

    CONSTRAINT "_EventSeriesToHost_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "_EventToEventSeries_B_index" ON "_EventToEventSeries"("B");

-- CreateIndex
CREATE INDEX "_EventToHost_B_index" ON "_EventToHost"("B");

-- CreateIndex
CREATE INDEX "_EventSeriesToHost_B_index" ON "_EventSeriesToHost"("B");

-- AddForeignKey
ALTER TABLE "_EventToEventSeries" ADD CONSTRAINT "_EventToEventSeries_A_fkey" FOREIGN KEY ("A") REFERENCES "Event"("notionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_EventToEventSeries" ADD CONSTRAINT "_EventToEventSeries_B_fkey" FOREIGN KEY ("B") REFERENCES "EventSeries"("notionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_EventToHost" ADD CONSTRAINT "_EventToHost_A_fkey" FOREIGN KEY ("A") REFERENCES "Event"("notionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_EventToHost" ADD CONSTRAINT "_EventToHost_B_fkey" FOREIGN KEY ("B") REFERENCES "Host"("notionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_EventSeriesToHost" ADD CONSTRAINT "_EventSeriesToHost_A_fkey" FOREIGN KEY ("A") REFERENCES "EventSeries"("notionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_EventSeriesToHost" ADD CONSTRAINT "_EventSeriesToHost_B_fkey" FOREIGN KEY ("B") REFERENCES "Host"("notionId") ON DELETE CASCADE ON UPDATE CASCADE;
