CREATE TABLE assessment_price (
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  model text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('AUD','USD','EUR','GBP','NZD','CAD')),
  input_rate numeric(16,8) NOT NULL CHECK (input_rate >= 0),
  output_rate numeric(16,8) NOT NULL CHECK (output_rate >= 0),
  PRIMARY KEY(owner,model)
);

CREATE TABLE import_approval (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch uuid NOT NULL REFERENCES import_batch(id) ON DELETE CASCADE,
  quote jsonb NOT NULL,
  review_key text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(batch,review_key)
);

ALTER TABLE upload_session DROP CONSTRAINT upload_session_state_check;
ALTER TABLE upload_session ADD CONSTRAINT upload_session_state_check CHECK
  (state IN ('transferring','staged','uploaded','excluded'));
ALTER TABLE upload_session ADD COLUMN review_required boolean NOT NULL DEFAULT false;
ALTER TABLE upload_session ADD COLUMN photo_hashes text[];
ALTER TABLE upload_session ADD COLUMN approval uuid REFERENCES import_approval(id);
CREATE INDEX upload_session_review ON upload_session(owner,batch) WHERE review_required;
ALTER TABLE asset ADD COLUMN assessment_approval uuid REFERENCES import_approval(id) ON DELETE SET NULL;

CREATE TABLE photo_assessment_usage (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  asset uuid REFERENCES asset(id) ON DELETE SET NULL,
  approval uuid REFERENCES import_approval(id) ON DELETE SET NULL,
  model text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reassessment boolean NOT NULL,
  input_tokens integer NOT NULL,
  output_tokens integer NOT NULL,
  measured boolean NOT NULL,
  currency text,
  estimated_cost numeric(20,12)
);
CREATE INDEX assessment_usage_owner_time ON photo_assessment_usage(owner,created_at);
CREATE INDEX assessment_usage_asset_time ON photo_assessment_usage(asset,created_at DESC);
