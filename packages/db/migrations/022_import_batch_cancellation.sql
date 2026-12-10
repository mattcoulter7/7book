ALTER TABLE import_batch ADD COLUMN canceled_at timestamptz;
CREATE INDEX upload_processing_source ON upload_session(asset,owner,updated_at DESC) WHERE started_processing;
