ALTER TABLE processing_task ADD COLUMN owner uuid;

CREATE FUNCTION seven_processing_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payload ? 'upload' THEN
    SELECT owner INTO NEW.owner FROM upload_session WHERE id=(NEW.payload->>'upload')::uuid;
  ELSIF NEW.payload ? 'draft' THEN
    SELECT p.owner INTO NEW.owner FROM memory_story_draft d JOIN memory m ON m.id=d.memory
      JOIN project p ON p.id=m.project WHERE d.id=(NEW.payload->>'draft')::uuid;
  ELSIF NEW.payload ? 'asset' THEN
    SELECT owner INTO NEW.owner FROM asset WHERE id=(NEW.payload->>'asset')::uuid;
  END IF;
  RETURN NEW;
END; $$;

CREATE TRIGGER seven_processing_owner BEFORE INSERT OR UPDATE OF payload ON processing_task
  FOR EACH ROW EXECUTE FUNCTION seven_processing_owner();

UPDATE processing_task SET payload=payload WHERE kind IN ('complete','prepare','group','vision','embedding','story','suggest');

CREATE INDEX processing_owner_turn ON processing_task(owner,kind,started_at DESC) WHERE owner IS NOT NULL;
