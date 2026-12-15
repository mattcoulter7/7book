CREATE TABLE google_drive_import (
  id uuid PRIMARY KEY,
  batch uuid UNIQUE NOT NULL REFERENCES import_batch(id) ON DELETE CASCADE,
  token text,
  expires_at timestamptz NOT NULL,
  lease uuid,
  lease_until timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'importing' CHECK (state IN ('importing','done','failed')),
  attempts integer NOT NULL DEFAULT 0
);
CREATE TABLE google_drive_item (
  import uuid NOT NULL REFERENCES google_drive_import(id) ON DELETE CASCADE,
  file text NOT NULL,
  resource_key text,
  upload uuid NOT NULL DEFAULT gen_random_uuid(),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','done','failed')),
  PRIMARY KEY(import,file)
);
