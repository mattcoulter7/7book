ALTER TABLE place_resolution_window ADD COLUMN project uuid;
ALTER TABLE place_resolution_window ADD FOREIGN KEY(project,owner) REFERENCES project(id,owner) ON DELETE CASCADE;
CREATE INDEX place_resolution_window_scope ON place_resolution_window(owner,project,local_day,hour_bucket);
CREATE TABLE book_place_resolution_input (
  owner uuid NOT NULL,
  project uuid NOT NULL,
  asset uuid NOT NULL,
  window_id uuid NOT NULL REFERENCES place_resolution_window(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  PRIMARY KEY(project,asset),
  FOREIGN KEY(project,asset,owner) REFERENCES project_asset(project,asset,owner) ON DELETE CASCADE
);
CREATE INDEX book_place_resolution_input_window ON book_place_resolution_input(window_id,asset);
CREATE TABLE book_place_resolution_candidate (
  owner uuid NOT NULL,
  project uuid NOT NULL,
  asset uuid NOT NULL,
  window_id uuid NOT NULL REFERENCES place_resolution_window(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  decision jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  skipped_fingerprint text,
  rejected_ids text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY(project,asset),
  FOREIGN KEY(project,asset,owner) REFERENCES project_asset(project,asset,owner) ON DELETE CASCADE
);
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
    SELECT owner,project INTO actor,book FROM place_resolution_window WHERE id=(NEW.payload->>'window')::uuid;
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
