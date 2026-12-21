CREATE TABLE project_place_question_choice (
  project uuid NOT NULL,
  asset uuid NOT NULL,
  fingerprint text NOT NULL,
  skipped boolean NOT NULL DEFAULT false,
  rejected_ids text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (project,asset),
  FOREIGN KEY (project,asset) REFERENCES project_asset(project,asset) ON DELETE CASCADE
);

CREATE TABLE place_vision_cache (
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  key text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner,key)
);

-- Keep canonical geometry and names stable against stale legacy metadata writers.
CREATE OR REPLACE FUNCTION protect_v2_memory() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v smallint; book_owner uuid;
BEGIN
  SELECT pipeline_version,owner INTO v,book_owner FROM project WHERE id=COALESCE(NEW.project,OLD.project);
  IF v IS DISTINCT FROM 2 THEN RETURN COALESCE(NEW,OLD); END IF;
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'v2 memories retain their place-day keys';
  END IF;
  IF NEW.place_id IS NULL OR NEW.local_day IS NULL OR NEW.trip IS NOT NULL OR
    NOT EXISTS (SELECT 1 FROM place WHERE id=NEW.place_id AND owner=book_owner) THEN
    RAISE EXCEPTION 'invalid v2 place-day memory';
  END IF;
  IF TG_OP='UPDATE' AND (OLD.place_id,OLD.local_day) IS DISTINCT FROM (NEW.place_id,NEW.local_day) THEN
    RAISE EXCEPTION 'v2 memory key is immutable';
  END IF;
  IF current_setting('seven.place_projection',true) IS DISTINCT FROM 'on' THEN
    IF TG_OP='INSERT' THEN RAISE EXCEPTION 'v2 memories are derived by placement'; END IF;
    IF (NEW.location,NEW.latitude,NEW.longitude,NEW.location_confirmed,NEW.google_place_id,NEW.place_identity)
      IS DISTINCT FROM (OLD.location,OLD.latitude,OLD.longitude,OLD.location_confirmed,OLD.google_place_id,OLD.place_identity) THEN
      RAISE EXCEPTION 'v2 memory locations derive from the canonical place';
    END IF;
  END IF;
  RETURN NEW;
END $$;