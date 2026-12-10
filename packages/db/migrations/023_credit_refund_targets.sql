ALTER TABLE credit_lot ADD COLUMN refund_target integer NOT NULL DEFAULT 0
  CHECK (refund_target BETWEEN 0 AND granted);
