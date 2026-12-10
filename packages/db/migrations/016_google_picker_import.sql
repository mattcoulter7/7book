CREATE TABLE google_photo_import (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id),
  project uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('authorization','connecting','picking','importing','done','failed','canceled')),
  claim text UNIQUE,
  verifier text,
  token text,
  picker_session text,
  picker_uri text,
  poll_seconds integer NOT NULL DEFAULT 5,
  cursor text,
  available_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  lease uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  terms_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project,owner) REFERENCES project(id,owner) ON DELETE CASCADE
);
CREATE UNIQUE INDEX google_one_active_import ON google_photo_import(owner)
  WHERE state IN ('authorization','connecting','picking','importing');
CREATE INDEX google_photo_import_due ON google_photo_import(available_at) WHERE state IN ('picking','importing');

CREATE TABLE google_photo_import_item (
  import uuid NOT NULL REFERENCES google_photo_import(id) ON DELETE CASCADE,
  source_hash text NOT NULL,
  upload uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','queued','skipped')),
  PRIMARY KEY (import,source_hash)
);
