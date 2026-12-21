ALTER TABLE project ADD COLUMN pipeline_version smallint NOT NULL DEFAULT 1 CHECK (pipeline_version IN (1,2));
ALTER TABLE import_batch ADD UNIQUE (id,owner);
ALTER TABLE project_asset ADD UNIQUE (project,asset,owner);

CREATE TABLE project_source_batch (
  project uuid NOT NULL,
  owner uuid NOT NULL,
  batch uuid NOT NULL,
  attached_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project,batch),
  FOREIGN KEY (project,owner) REFERENCES project(id,owner) ON DELETE CASCADE,
  FOREIGN KEY (batch,owner) REFERENCES import_batch(id,owner) ON DELETE CASCADE
);

CREATE TABLE place (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  label text CHECK (length(label) BETWEEN 1 AND 200),
  latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude BETWEEN -180 AND 180),
  kind text NOT NULL CHECK (kind IN ('private','venue','site')),
  regions text[] NOT NULL DEFAULT '{}',
  source text NOT NULL,
  display_policy text NOT NULL DEFAULT 'durable' CHECK (display_policy IN ('durable','live')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,owner),
  CHECK ((latitude IS NULL)=(longitude IS NULL)),
  CHECK (label IS NOT NULL OR display_policy='live')
);
CREATE INDEX place_owner_point ON place(owner,latitude,longitude) WHERE latitude IS NOT NULL;

CREATE TABLE place_alias (
  owner uuid NOT NULL,
  place_id uuid NOT NULL,
  namespace text NOT NULL,
  external_id text NOT NULL,
  PRIMARY KEY (owner,namespace,external_id),
  FOREIGN KEY (place_id,owner) REFERENCES place(id,owner) ON DELETE CASCADE
);

CREATE TABLE photo_capture_fact (
  owner uuid NOT NULL,
  asset uuid PRIMARY KEY,
  local_day date,
  instant timestamptz,
  local_time text,
  device text,
  variant_keys text[] NOT NULL DEFAULT '{}',
  latitude double precision,
  longitude double precision,
  fingerprint text NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  FOREIGN KEY (asset,owner) REFERENCES asset(id,owner) ON DELETE CASCADE
);
CREATE INDEX capture_owner_day_time ON photo_capture_fact(owner,local_day,instant,asset);
CREATE INDEX capture_variant_keys ON photo_capture_fact USING gin(variant_keys);

CREATE TABLE photo_place_decision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL,
  project uuid,
  asset uuid NOT NULL,
  place_id uuid,
  mode text NOT NULL CHECK (mode IN ('manual','clear','automatic','inherit')),
  source text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '[]',
  confidence text NOT NULL DEFAULT 'unplaced' CHECK (confidence IN ('unplaced','verified','high')),
  algorithm text,
  input_fingerprint text,
  revision bigint NOT NULL DEFAULT 1,
  capture_override boolean NOT NULL DEFAULT false,
  capture_day date,
  capture_instant timestamptz,
  capture_local_time text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (asset,owner) REFERENCES asset(id,owner) ON DELETE CASCADE,
  FOREIGN KEY (project,owner) REFERENCES project(id,owner) ON DELETE CASCADE,
  FOREIGN KEY (project,asset,owner) REFERENCES project_asset(project,asset,owner) ON DELETE CASCADE,
  FOREIGN KEY (place_id,owner) REFERENCES place(id,owner),
  CHECK ((place_id IS NOT NULL)=(mode IN ('manual','automatic')))
);
CREATE UNIQUE INDEX photo_place_library ON photo_place_decision(owner,asset) WHERE project IS NULL;
CREATE UNIQUE INDEX photo_place_book ON photo_place_decision(project,asset) WHERE project IS NOT NULL;
CREATE INDEX photo_place_by_place ON photo_place_decision(place_id);
CREATE TABLE place_evidence_dependency (
  decision uuid NOT NULL REFERENCES photo_place_decision(id) ON DELETE CASCADE,
  evidence_asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  PRIMARY KEY (decision,evidence_asset)
);
CREATE INDEX evidence_reverse ON place_evidence_dependency(evidence_asset);

CREATE TABLE place_change (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  actor uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  project uuid,
  request_id uuid NOT NULL,
  request jsonb NOT NULL,
  source text NOT NULL,
  result jsonb,
  undone_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project,owner) REFERENCES project(id,owner) ON DELETE CASCADE,
  UNIQUE (actor,request_id)
);
CREATE TABLE place_change_item (
  change_id uuid NOT NULL REFERENCES place_change(id) ON DELETE CASCADE,
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  before_value jsonb,
  after_value jsonb NOT NULL,
  after_revision bigint NOT NULL,
  PRIMARY KEY (change_id,asset)
);

ALTER TABLE memory ADD COLUMN place_id uuid REFERENCES place(id);
ALTER TABLE memory ADD COLUMN local_day date;
ALTER TABLE memory ADD CHECK ((place_id IS NULL)=(local_day IS NULL));
ALTER TABLE memory ADD CHECK (place_id IS NULL OR (trip IS NULL AND start_date IS NOT DISTINCT FROM local_day AND end_date IS NOT DISTINCT FROM local_day));
CREATE UNIQUE INDEX memory_place_day ON memory(project,place_id,local_day) WHERE place_id IS NOT NULL;

CREATE TABLE photo_editorial_intent (
  project uuid NOT NULL,
  asset uuid NOT NULL,
  excluded boolean NOT NULL,
  focal_x double precision NOT NULL,
  focal_y double precision NOT NULL,
  stack_preferred_at timestamptz,
  pinned boolean NOT NULL,
  reviewed boolean NOT NULL,
  was_hero boolean NOT NULL,
  PRIMARY KEY (project,asset),
  FOREIGN KEY (project,asset) REFERENCES project_asset(project,asset) ON DELETE CASCADE
);
CREATE TABLE photo_pair_intent (
  project uuid NOT NULL,
  left_asset uuid NOT NULL,
  right_asset uuid NOT NULL,
  together boolean NOT NULL,
  CHECK (left_asset<right_asset),
  PRIMARY KEY (project,left_asset,right_asset),
  FOREIGN KEY (project,left_asset) REFERENCES project_asset(project,asset) ON DELETE CASCADE,
  FOREIGN KEY (project,right_asset) REFERENCES project_asset(project,asset) ON DELETE CASCADE
);

-- Version-gated integrity defense against legacy paths and stale clients.
CREATE FUNCTION protect_v2_memory() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF TG_OP='INSERT' AND current_setting('seven.place_projection',true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'v2 memories are derived by placement';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_v2_memory BEFORE INSERT OR UPDATE OR DELETE ON memory FOR EACH ROW EXECUTE FUNCTION protect_v2_memory();

CREATE FUNCTION protect_v2_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM project WHERE id=COALESCE(NEW.project,OLD.project) AND pipeline_version=2)
    AND current_setting('seven.place_projection',true) IS DISTINCT FROM 'on' THEN
    IF TG_OP='DELETE' AND NOT EXISTS (SELECT 1 FROM project_asset WHERE project=OLD.project AND asset=OLD.asset) THEN
      RETURN OLD;
    END IF;
    IF TG_OP<>'UPDATE' OR (NEW.memory,NEW.project,NEW.asset) IS DISTINCT FROM (OLD.memory,OLD.project,OLD.asset) THEN
      RAISE EXCEPTION 'v2 membership is derived by placement';
    END IF;
  END IF;
  RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER protect_v2_membership BEFORE INSERT OR UPDATE OR DELETE ON memory_asset FOR EACH ROW EXECUTE FUNCTION protect_v2_membership();
