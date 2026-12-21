-- Device receipt counts survive cleanup of completed TUS sessions. Count only
-- top-level files, and retain actual received transitions once observed.
ALTER TABLE import_batch ADD COLUMN registered_files integer NOT NULL DEFAULT 0 CHECK (registered_files>=0),
  ADD COLUMN received_files integer NOT NULL DEFAULT 0 CHECK (received_files>=0 AND received_files<=registered_files);
ALTER TABLE upload_session ADD COLUMN counted_device_file boolean NOT NULL DEFAULT false;

UPDATE upload_session u SET counted_device_file=true FROM import_batch b
  WHERE u.batch=b.id AND b.expected_files IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM archive_import_entry e WHERE e.upload=u.id);
UPDATE import_batch b SET registered_files=(SELECT count(*) FROM upload_session u WHERE u.batch=b.id AND u.counted_device_file),
  received_files=(SELECT count(*) FROM upload_session u WHERE u.batch=b.id AND u.counted_device_file AND
    (u.state IN ('staged','uploaded') OR u.approval IS NOT NULL OR u.state='excluded' AND u.photo_hashes=ARRAY[]::text[]))
  WHERE b.expected_files IS NOT NULL;

CREATE FUNCTION track_device_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE received boolean; was_received boolean;
BEGIN
  IF NOT NEW.counted_device_file THEN RETURN NEW; END IF;
  received := coalesce(NEW.state IN ('staged','uploaded') OR NEW.approval IS NOT NULL OR NEW.state='excluded' AND NEW.photo_hashes=ARRAY[]::text[],false);
  IF TG_OP='INSERT' THEN
    UPDATE import_batch SET registered_files=registered_files+1,received_files=received_files+received::int WHERE id=NEW.batch;
  ELSE
    was_received := coalesce(OLD.state IN ('staged','uploaded') OR OLD.approval IS NOT NULL OR OLD.state='excluded' AND OLD.photo_hashes=ARRAY[]::text[],false);
    IF received AND NOT was_received THEN
      UPDATE import_batch SET received_files=least(registered_files,received_files+1) WHERE id=NEW.batch;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER device_receipt_counts AFTER INSERT OR UPDATE OF state,approval,photo_hashes ON upload_session
  FOR EACH ROW EXECUTE FUNCTION track_device_receipt();
