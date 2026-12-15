# Notion owns the calendar data

Editors maintain Events, Event Series, and Hosts in Notion. A one-way sync projects those three data sources into PostgreSQL, and the homepage renders every event with `hasNotionPage = true` from PostgreSQL, including undated events. This keeps public reads available during a Notion outage and gives the app a typed schema it can migrate deliberately.

Use Notion page UUIDs for row identity and stable property IDs for the field mapping. Import reciprocal links once per relation pair and clear `hasNotionPage` on missing rows only after a complete read of all three sources. A single transaction applies the snapshot so a failed import preserves the last successful result.

An event belongs to at most one series. Store that link on the event row and reject a sync if an event links to multiple active series.

Store the Events Categories multi-select options by stable Notion option ID, with the name and color name from the property schema. Link events to any number of categories and reconcile the options in the same transaction as the event snapshot.

Store event bounds as `startsAt` and `endsAt` timestamps. Convert Notion date-only bounds to 12:00 a.m. on the first day and 11:59 p.m. on the last day in `America/Toronto`. A single date uses both bounds on that day. This gives every dated event a timestamp for calendar sorting.

Vercel's scheduler invokes a private function. Its schedule lives in `vercel.json`, and Vercel controls invocation access. This keeps schedule changes in version control and lets the app reuse the same importer from the command line and from Vercel.
