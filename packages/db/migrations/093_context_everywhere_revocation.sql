-- Retain only logical source identifiers so an already-confirmed import in a
-- different scope cannot restore a grant removed everywhere.
CREATE TABLE context_everywhere_revocation (
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  product text NOT NULL,
  source_key text NOT NULL,
  fingerprint text NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner,product,source_key,fingerprint)
);
CREATE INDEX context_revocation_fingerprint ON context_everywhere_revocation(owner,product,fingerprint);
