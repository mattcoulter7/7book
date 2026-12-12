CREATE TABLE memory_curation (
  memory uuid PRIMARY KEY REFERENCES memory(id) ON DELETE CASCADE,
  snapshot text NOT NULL,
  scores jsonb NOT NULL
);

CREATE INDEX processing_memory_curation ON processing_task ((payload->>'memory'))
  WHERE kind='suggest' AND payload ? 'snapshot' AND state IN ('pending','running','blocked');

-- Earlier suggestions compared one pair at a time. Retire unfinished jobs on upgrade.
UPDATE processing_task SET state='canceled',lease_until=NULL,lease_token=NULL
  WHERE kind='suggest' AND state IN ('pending','running','blocked');

-- Refresh only automatic memories. Reviewed spreads remain as saved.
UPDATE memory SET refresh_picks_at=now() WHERE automatic_picks AND included
  AND EXISTS (SELECT 1 FROM memory_asset WHERE memory=memory.id AND NOT excluded);

CREATE FUNCTION refresh_curation_after_asset_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.processing_canceled_at IS DISTINCT FROM NEW.processing_canceled_at
    OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at THEN
    UPDATE memory SET refresh_picks_at=now() WHERE automatic_picks AND id IN
      (SELECT memory FROM memory_asset WHERE asset=NEW.id AND NOT excluded);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER refresh_curation_after_asset_change AFTER UPDATE OF processing_canceled_at,deleted_at ON asset
  FOR EACH ROW EXECUTE FUNCTION refresh_curation_after_asset_change();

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
