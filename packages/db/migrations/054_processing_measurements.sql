ALTER TABLE photo_assessment_usage ADD COLUMN actual_cost_usd numeric(20,12);
ALTER TABLE photo_assessment_usage ADD COLUMN elapsed_ms integer;
ALTER TABLE photo_assessment_usage ADD COLUMN historical_key text UNIQUE;

CREATE TABLE processing_attempt (
  task uuid NOT NULL,
  lease uuid NOT NULL,
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  kind text NOT NULL,
  asset uuid REFERENCES asset(id) ON DELETE SET NULL,
  elapsed_ms integer NOT NULL CHECK (elapsed_ms >= 0),
  outcome text NOT NULL CHECK (outcome IN ('done','deferred','interrupted','failed')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(task,lease)
);
CREATE INDEX processing_attempt_owner_time ON processing_attempt(owner,recorded_at);
