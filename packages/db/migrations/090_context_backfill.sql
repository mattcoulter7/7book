-- A source and its affected population commit together. Long-running imports
-- schedule resolver windows through the existing ingestion outbox in chunks.
CREATE TABLE context_receipt_backfill (
  receipt uuid NOT NULL,
  owner uuid NOT NULL,
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  project uuid REFERENCES project(id) ON DELETE CASCADE,
  FOREIGN KEY(receipt,owner) REFERENCES context_import_receipt(id,owner) ON DELETE CASCADE,
  UNIQUE NULLS NOT DISTINCT(receipt,asset,project)
);
CREATE INDEX context_backfill_owner_asset ON context_receipt_backfill(owner,asset,project);
