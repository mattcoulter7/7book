-- The device declares the number of top-level files chosen in the same upload.
-- Older batches and provider transfers retain their existing receipt semantics.
ALTER TABLE import_batch ADD COLUMN expected_files integer CHECK (expected_files BETWEEN 1 AND 50000);
