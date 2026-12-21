-- pg_dump restores with an empty search_path. The generated people_keys column
-- invokes this immutable SQL function while its table is created, so its helper
-- must resolve even when public is not in the restoration session's search path.
CREATE OR REPLACE FUNCTION public.imported_photo_people_keys(metadata jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT ARRAY(SELECT DISTINCT lower(person) FROM unnest(public.imported_photo_people(metadata)) person)
$$;
