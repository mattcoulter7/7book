-- The changed observations are the causal boundary of a receipt. A partial
-- re-export of the same file need not receive credit for unchanged events.
CREATE TABLE context_receipt_observation (
  receipt uuid NOT NULL REFERENCES context_import_receipt(id) ON DELETE CASCADE,
  observation uuid NOT NULL REFERENCES context_observation(id) ON DELETE CASCADE,
  PRIMARY KEY(receipt,observation)
);
CREATE INDEX context_receipt_observation_reverse ON context_receipt_observation(observation,receipt);
