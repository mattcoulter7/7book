-- Keep a monotonic marker as well as the aggregate counters so retries of an
-- already received file cannot count towards a different outstanding file.
ALTER TABLE upload_session ADD COLUMN received_device_file boolean NOT NULL DEFAULT false;
UPDATE upload_session SET received_device_file=true WHERE counted_device_file AND
  (state IN ('staged','uploaded') OR approval IS NOT NULL OR photo_hashes IS NOT NULL);
UPDATE import_batch b SET received_files=greatest(b.received_files,(SELECT count(*)::int FROM upload_session u WHERE u.batch=b.id AND u.received_device_file))
  WHERE b.expected_files IS NOT NULL;

DROP TRIGGER device_receipt_counts ON upload_session;
CREATE OR REPLACE FUNCTION track_device_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE received boolean;
BEGIN
  IF NOT NEW.counted_device_file THEN RETURN NEW; END IF;
  received := coalesce(NEW.state IN ('staged','uploaded') OR NEW.approval IS NOT NULL OR NEW.photo_hashes IS NOT NULL,false);
  IF TG_OP='INSERT' THEN
    NEW.received_device_file := received;
    UPDATE import_batch SET registered_files=registered_files+1,received_files=received_files+received::int WHERE id=NEW.batch;
  ELSE
    NEW.received_device_file := OLD.received_device_file OR received;
    IF NEW.received_device_file AND NOT OLD.received_device_file THEN
      UPDATE import_batch SET received_files=least(registered_files,received_files+1) WHERE id=NEW.batch;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER device_receipt_counts BEFORE INSERT OR UPDATE OF state,approval,photo_hashes ON upload_session
  FOR EACH ROW EXECUTE FUNCTION track_device_receipt();
