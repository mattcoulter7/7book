CREATE TABLE google_calendar_authorization (
  owner uuid PRIMARY KEY REFERENCES app_profile(id) ON DELETE CASCADE,
  state_hash text UNIQUE NOT NULL,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL,
  exchanging boolean NOT NULL DEFAULT false
);

CREATE TABLE google_calendar_connection (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid UNIQUE NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  refresh_secret text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  needs_reconnect boolean NOT NULL DEFAULT false,
  UNIQUE (id,owner)
);

CREATE TABLE google_calendar_photo_place (
  asset uuid PRIMARY KEY,
  owner uuid NOT NULL,
  connection uuid NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  lease uuid,
  state text NOT NULL CHECK (state IN ('checking','none','suggested','matched')),
  name text,
  latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude BETWEEN -180 AND 180),
  regions jsonb NOT NULL DEFAULT '[]',
  FOREIGN KEY (asset,owner) REFERENCES asset(id,owner) ON DELETE CASCADE,
  FOREIGN KEY (connection,owner) REFERENCES google_calendar_connection(id,owner) ON DELETE CASCADE,
  CHECK ((latitude IS NULL) = (longitude IS NULL))
);

CREATE INDEX google_calendar_photo_place_owner ON google_calendar_photo_place(owner,state);
ALTER TABLE memory ADD COLUMN place_regions jsonb NOT NULL DEFAULT '[]';
