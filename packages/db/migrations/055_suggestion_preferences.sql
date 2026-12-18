CREATE TABLE book_suggestion_preference (
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('gps','calendar','place','date')),
  enabled boolean NOT NULL,
  checked_at timestamptz,
  PRIMARY KEY(project,type)
);

ALTER TABLE photo_metadata_change ADD COLUMN suggestion_type text;
ALTER TABLE photo_metadata_change ADD COLUMN automatic boolean NOT NULL DEFAULT false;
CREATE INDEX photo_metadata_change_automatic ON photo_metadata_change(project,suggestion_type,created_at)
  WHERE automatic AND undone_at IS NULL;
