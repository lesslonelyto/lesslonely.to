-- Enable PostgreSQL trigram fuzzy matching and diacritic normalization.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- Immutable normalization helper so expression GIN indexes are safe across search_path changes.
CREATE OR REPLACE FUNCTION public.ll_normalize_search(input text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT lower(public.unaccent('public.unaccent', coalesce(input, '')));
$$;

-- Weighted full-text GIN index on Event (A: name, B: place name/address, C: description).
CREATE INDEX IF NOT EXISTS "Event_search_tsv_idx"
  ON "Event"
  USING GIN (
    (
      setweight(to_tsvector('english', public.ll_normalize_search(name)), 'A') ||
      setweight(
        to_tsvector(
          'english',
          public.ll_normalize_search(coalesce(place->>'name', '') || ' ' || coalesce(place->>'address', ''))
        ),
        'B'
      ) ||
      setweight(to_tsvector('english', public.ll_normalize_search(description)), 'C')
    )
  );

-- Trigram GIN indexes for typo-tolerant fuzzy search across Event fields.
CREATE INDEX IF NOT EXISTS "Event_name_trgm_idx"
  ON "Event"
  USING GIN (public.ll_normalize_search(name) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Event_place_trgm_idx"
  ON "Event"
  USING GIN (
    public.ll_normalize_search(coalesce(place->>'name', '') || ' ' || coalesce(place->>'address', ''))
    gin_trgm_ops
  );

CREATE INDEX IF NOT EXISTS "Event_description_trgm_idx"
  ON "Event"
  USING GIN (public.ll_normalize_search(description) gin_trgm_ops);

-- Weighted full-text & trigram GIN indexes on Host (A: name, B: type, C: description).
CREATE INDEX IF NOT EXISTS "Host_search_tsv_idx"
  ON "Host"
  USING GIN (
    (
      setweight(to_tsvector('english', public.ll_normalize_search(name)), 'A') ||
      setweight(to_tsvector('english', public.ll_normalize_search(coalesce(type, ''))), 'B') ||
      setweight(to_tsvector('english', public.ll_normalize_search(description)), 'C')
    )
  );

CREATE INDEX IF NOT EXISTS "Host_name_trgm_idx"
  ON "Host"
  USING GIN (public.ll_normalize_search(name) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Host_description_trgm_idx"
  ON "Host"
  USING GIN (public.ll_normalize_search(description) gin_trgm_ops);

-- Trigram GIN indexes on EventSeries and EventCategory names for related-entity fuzzy matching.
CREATE INDEX IF NOT EXISTS "EventSeries_name_trgm_idx"
  ON "EventSeries"
  USING GIN (public.ll_normalize_search(name) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "EventCategory_name_trgm_idx"
  ON "EventCategory"
  USING GIN (public.ll_normalize_search(name) gin_trgm_ops);
