CREATE TABLE photo_comparison (
  memory uuid NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  left_asset uuid NOT NULL REFERENCES asset(id),
  right_asset uuid NOT NULL REFERENCES asset(id),
  version text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(memory,left_asset,right_asset,version),
  CHECK(left_asset<right_asset)
);
CREATE OR REPLACE FUNCTION seven_task_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; book uuid; photo uuid;
BEGIN
  IF NEW.kind NOT IN ('complete','prepare','group','vision','embedding','story','suggest') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.state=NEW.state AND OLD.generation=NEW.generation THEN RETURN NEW; END IF;
  IF NEW.state='pending' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.requested',NEW.available_at) ON CONFLICT DO NOTHING;
  ELSIF NEW.state='failed' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.deadletter',now()) ON CONFLICT DO NOTHING;
  END IF;
  IF NEW.payload ? 'upload' THEN
    SELECT owner,project INTO actor,book FROM upload_session WHERE id=(NEW.payload->>'upload')::uuid;
  ELSIF NEW.payload ? 'draft' THEN
    SELECT p.owner,p.id INTO actor,book FROM memory_story_draft d JOIN memory m ON m.id=d.memory
      JOIN project p ON p.id=m.project WHERE d.id=(NEW.payload->>'draft')::uuid;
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
