CREATE TABLE google_drive_authorization (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  state text UNIQUE NOT NULL,
  verifier text,
  token text,
  expires_at timestamptz NOT NULL
);
CREATE INDEX google_drive_authorization_expiry ON google_drive_authorization(expires_at);
