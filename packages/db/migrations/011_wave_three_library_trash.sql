ALTER TABLE asset ADD COLUMN purge_pending boolean NOT NULL DEFAULT false;
CREATE INDEX asset_trash_age ON asset(deleted_at,id) WHERE deleted_at IS NOT NULL;

CREATE TABLE library_removal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  assets uuid[] NOT NULL,
  removed_at timestamptz NOT NULL,
  undone_at timestamptz
);
