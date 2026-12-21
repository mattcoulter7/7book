-- A new-book source can be transferred and approved before a draft exists.
-- One durable intent may contain multiple batches, including split archives.
CREATE TABLE book_import_intent (
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  request_key uuid NOT NULL,
  library_project uuid NOT NULL,
  project uuid REFERENCES project(id) ON DELETE SET NULL,
  completed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  retry_at timestamptz NOT NULL DEFAULT now(),
  issue text,
  PRIMARY KEY (owner,request_key),
  FOREIGN KEY (library_project,owner) REFERENCES project(id,owner) ON DELETE CASCADE
);
ALTER TABLE import_batch ADD COLUMN book_intent uuid,
  ADD FOREIGN KEY (owner,book_intent) REFERENCES book_import_intent(owner,request_key);
CREATE INDEX import_batch_book_intent ON import_batch(owner,book_intent) WHERE book_intent IS NOT NULL;
ALTER TABLE google_photo_import ADD COLUMN book_intent uuid,
  ADD FOREIGN KEY (owner,book_intent) REFERENCES book_import_intent(owner,request_key);
ALTER TABLE google_drive_authorization ADD COLUMN book_intent uuid,
  ADD FOREIGN KEY (owner,book_intent) REFERENCES book_import_intent(owner,request_key);
