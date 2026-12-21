-- Persist readiness and membership changes in their own transaction. The
-- worker checks active grants under the owner lock after either commit order.
ALTER TABLE place_resolution_window ADD COLUMN context_requested_version bigint NOT NULL DEFAULT 0;
ALTER TABLE context_import_receipt ADD COLUMN allow_photos boolean NOT NULL DEFAULT false;
ALTER TABLE context_import_receipt ADD COLUMN book_intent uuid;
ALTER TABLE context_import_receipt ADD COLUMN photo_project uuid REFERENCES project(id) ON DELETE SET NULL;
ALTER TABLE context_import_file ADD COLUMN photo_upload uuid UNIQUE;
ALTER TABLE context_import_file ADD COLUMN photo_handed_at timestamptz;
ALTER TABLE context_import_file ADD COLUMN raw_purged_at timestamptz;

CREATE TABLE context_staging_cleanup (
  id uuid PRIMARY KEY,
  available_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION queue_context_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO context_staging_cleanup(id) VALUES(OLD.id) ON CONFLICT DO NOTHING;
  RETURN OLD;
END; $$;
CREATE TRIGGER context_deleted_file AFTER DELETE ON context_import_file
  FOR EACH ROW EXECUTE FUNCTION queue_context_cleanup();

CREATE TABLE context_receipt_member (
  receipt uuid NOT NULL REFERENCES context_import_receipt(id) ON DELETE CASCADE,
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  project uuid REFERENCES project(id) ON DELETE CASCADE,
  UNIQUE NULLS NOT DISTINCT(receipt,asset,project)
);
CREATE INDEX context_receipt_member_asset ON context_receipt_member(asset,project,receipt);
CREATE FUNCTION queue_context_membership() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; book uuid; actor uuid;
BEGIN
  IF TG_TABLE_NAME='asset' THEN
    IF NEW.state<>'ready' OR NEW.deleted_at IS NOT NULL OR NEW.processing_canceled_at IS NOT NULL THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND OLD.state='ready' AND OLD.deleted_at IS NULL AND OLD.processing_canceled_at IS NULL THEN RETURN NEW; END IF;
    actor=NEW.owner; target=NEW.id;
  ELSE
    IF NOT NEW.included THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND OLD.included THEN RETURN NEW; END IF;
    actor=NEW.owner; target=NEW.asset; book=NEW.project;
    IF NOT EXISTS(SELECT 1 FROM project p WHERE p.id=book AND p.owner=actor AND p.pipeline_version=2 AND NOT p.library_import) THEN RETURN NEW; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM context_import_receipt r WHERE r.owner=actor AND r.state IN ('confirmed','active'))
    AND NOT EXISTS(SELECT 1 FROM context_import c WHERE c.owner=actor AND c.state='active')
    AND NOT EXISTS(SELECT 1 FROM upload_session u WHERE u.owner=actor AND u.context_scope IS NOT NULL AND u.state IN ('transferring','staged'))
  THEN RETURN NEW; END IF;
  INSERT INTO processing_task(kind,input_key,payload,owner,available_at)
    VALUES('context_import','membership:'||target::text||':'||coalesce(book::text,'library'),
      jsonb_build_object('owner',actor,'asset',target,'project',book),actor,now())
  ON CONFLICT(kind,input_key) DO UPDATE SET state='pending',attempt=0,lease_token=NULL,lease_until=NULL,
    dispatched_at=NULL,available_at=now(),error=NULL;
  RETURN NEW;
END; $$;
CREATE TRIGGER context_asset_ready AFTER INSERT OR UPDATE OF state,deleted_at,processing_canceled_at ON asset
  FOR EACH ROW EXECUTE FUNCTION queue_context_membership();
CREATE TRIGGER context_book_attachment AFTER INSERT OR UPDATE OF included ON project_asset
  FOR EACH ROW EXECUTE FUNCTION queue_context_membership();
