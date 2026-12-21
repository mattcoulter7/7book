-- Fixed, owner-scoped result sets for bulk commands. Newly arrived photos are
-- excluded until a customer deliberately selects the new results.
CREATE TABLE gallery_selection_snapshot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  project uuid REFERENCES project(id) ON DELETE CASCADE,
  reuse boolean NOT NULL DEFAULT false,
  revision integer,
  assets uuid[] NOT NULL,
  versions jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '20 minutes'
);
CREATE INDEX gallery_selection_expiry ON gallery_selection_snapshot(expires_at);
