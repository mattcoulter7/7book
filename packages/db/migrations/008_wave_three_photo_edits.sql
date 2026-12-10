CREATE TABLE photo_metadata_change (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  project uuid REFERENCES project(id) ON DELETE CASCADE,
  photos jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz
);
