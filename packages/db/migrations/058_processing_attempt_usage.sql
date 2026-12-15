ALTER TABLE processing_attempt ADD COLUMN input_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE processing_attempt ADD COLUMN output_tokens bigint NOT NULL DEFAULT 0;
ALTER TABLE processing_attempt ADD COLUMN actual_cost_usd numeric(20,12);
