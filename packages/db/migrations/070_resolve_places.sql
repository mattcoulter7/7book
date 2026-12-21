ALTER TABLE processing_task DROP CONSTRAINT processing_task_kind_check;
ALTER TABLE processing_task ADD CONSTRAINT processing_task_kind_check
  CHECK(kind IN ('prepare','embedding','vision','group','suggest','export','complete','story','orientation','resolve_places'));

CREATE TABLE place_resolution_window (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  window_key text NOT NULL,
  local_day date,
  hour_bucket smallint CHECK(hour_bucket BETWEEN 0 AND 11),
  requested_version bigint NOT NULL DEFAULT 1,
  completed_version bigint NOT NULL DEFAULT 0,
  UNIQUE (owner,window_key)
);
CREATE TABLE place_resolution_input (
  owner uuid NOT NULL,
  asset uuid PRIMARY KEY,
  window_id uuid NOT NULL REFERENCES place_resolution_window(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  FOREIGN KEY(asset,owner) REFERENCES asset(id,owner) ON DELETE CASCADE
);
CREATE INDEX place_resolution_inputs ON place_resolution_input(window_id,asset);
CREATE TABLE place_resolution_candidate (
  owner uuid NOT NULL,
  asset uuid PRIMARY KEY,
  window_id uuid NOT NULL REFERENCES place_resolution_window(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  decision jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  skipped_fingerprint text,
  rejected_ids text[] NOT NULL DEFAULT '{}',
  FOREIGN KEY(asset,owner) REFERENCES asset(id,owner) ON DELETE CASCADE
);
CREATE TABLE place_resolution_run (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  window_id uuid NOT NULL REFERENCES place_resolution_window(id) ON DELETE CASCADE,
  version bigint NOT NULL,
  asset_count integer NOT NULL,
  provider_calls integer NOT NULL,
  elapsed_ms integer NOT NULL,
  shadow boolean NOT NULL,
  assignment_count integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION seven_processing_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind='resolve_places' THEN
    SELECT owner INTO NEW.owner FROM place_resolution_window WHERE id=(NEW.payload->>'window')::uuid;
    IF NEW.owner IS NULL THEN RAISE EXCEPTION 'invalid placement window'; END IF;
  ELSIF NEW.payload ? 'upload' THEN
    SELECT owner INTO NEW.owner FROM upload_session WHERE id=(NEW.payload->>'upload')::uuid;
  ELSIF NEW.payload ? 'draft' THEN
    SELECT p.owner INTO NEW.owner FROM memory_story_draft d JOIN memory m ON m.id=d.memory
      JOIN project p ON p.id=m.project WHERE d.id=(NEW.payload->>'draft')::uuid;
  ELSIF NEW.payload ? 'asset' THEN
    SELECT owner INTO NEW.owner FROM asset WHERE id=(NEW.payload->>'asset')::uuid;
  END IF;
  RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION seven_task_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; book uuid; photo uuid;
BEGIN
  IF NEW.kind NOT IN ('complete','prepare','group','vision','embedding','story','suggest','orientation','resolve_places') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.state=NEW.state AND OLD.generation=NEW.generation THEN RETURN NEW; END IF;
  IF NEW.state='pending' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.requested',NEW.available_at) ON CONFLICT DO NOTHING;
  ELSIF NEW.state='failed' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.deadletter',now()) ON CONFLICT DO NOTHING;
  END IF;
  IF NEW.kind='resolve_places' THEN
    actor=NEW.owner;
  ELSIF NEW.payload ? 'upload' THEN
    SELECT owner,project INTO actor,book FROM upload_session WHERE id=(NEW.payload->>'upload')::uuid;
  ELSIF NEW.payload ? 'draft' THEN
    SELECT p.owner,p.id INTO actor,book FROM memory_story_draft d JOIN memory m ON m.id=d.memory
      JOIN project p ON p.id=m.project WHERE d.id=(NEW.payload->>'draft')::uuid;
  ELSIF NEW.kind='suggest' AND NEW.payload ? 'snapshot' THEN
    SELECT owner,id INTO actor,book FROM project WHERE id=(NEW.payload->>'project')::uuid;
  ELSIF NEW.payload ? 'asset' THEN
    photo=(NEW.payload->>'asset')::uuid;
    SELECT owner INTO actor FROM asset WHERE id=photo;
    book=(NEW.payload->>'project')::uuid;
  END IF;
  IF actor IS NOT NULL THEN
    INSERT INTO workflow_transition(owner,project,asset,stage,kind,state,attempt)
      VALUES (actor,book,photo,NEW.id,NEW.kind,NEW.state,NEW.attempt);
  END IF;
  RETURN NEW;
END; $$;
