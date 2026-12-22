-- Existing books retain the exact current layout. A new book explicitly opts
-- into Recommended in its creation transaction. The composition is a set of
-- renderer recipes over the authoritative selection rows, not another proof.
ALTER TABLE project ADD COLUMN length_mode text NOT NULL DEFAULT 'current'
  CHECK (length_mode IN ('current','compact','recommended','detailed','custom'));
ALTER TABLE project ADD COLUMN custom_inside_pages integer;
ALTER TABLE project ADD CONSTRAINT project_custom_length CHECK (
  (length_mode = 'custom' AND custom_inside_pages IS NOT NULL AND custom_inside_pages BETWEEN 1 AND 100000)
  OR (length_mode <> 'custom' AND custom_inside_pages IS NULL)
);
ALTER TABLE project ADD COLUMN book_composition jsonb;
ALTER TABLE project ADD COLUMN editorial_pending boolean NOT NULL DEFAULT false;
CREATE INDEX project_editorial_pending ON project (updated_at,id)
  WHERE editorial_pending AND archived_at IS NULL AND NOT library_import AND NOT historical_archive;

ALTER TABLE processing_task DROP CONSTRAINT processing_task_kind_check;
ALTER TABLE processing_task ADD CONSTRAINT processing_task_kind_check
  CHECK(kind IN ('prepare','embedding','vision','group','suggest','export','complete','story','orientation','resolve_places','context_import','compose_book'));
CREATE OR REPLACE FUNCTION seven_task_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; book uuid; photo uuid;
BEGIN
  IF NEW.kind NOT IN ('complete','prepare','group','vision','embedding','story','suggest','orientation','resolve_places','context_import','compose_book') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.state=NEW.state AND OLD.generation=NEW.generation THEN RETURN NEW; END IF;
  IF NEW.state='pending' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.requested',NEW.available_at) ON CONFLICT DO NOTHING;
  ELSIF NEW.state='failed' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.deadletter',now()) ON CONFLICT DO NOTHING;
  END IF;
  IF NEW.kind='context_import' THEN
    SELECT owner,origin_project INTO actor,book FROM context_import_receipt WHERE id=(NEW.payload->>'receipt')::uuid;
  ELSIF NEW.kind='resolve_places' THEN
    SELECT owner,project INTO actor,book FROM place_resolution_window WHERE id=(NEW.payload->>'window')::uuid;
  ELSIF NEW.payload ? 'upload' THEN
    SELECT owner,project INTO actor,book FROM upload_session WHERE id=(NEW.payload->>'upload')::uuid;
  ELSIF NEW.payload ? 'draft' THEN
    SELECT p.owner,p.id INTO actor,book FROM memory_story_draft d JOIN memory m ON m.id=d.memory
      JOIN project p ON p.id=m.project WHERE d.id=(NEW.payload->>'draft')::uuid;
  ELSIF NEW.kind='compose_book' OR NEW.kind='suggest' AND NEW.payload ? 'snapshot' THEN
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

