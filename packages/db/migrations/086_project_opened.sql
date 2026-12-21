-- Customer recency is independent of automatic processing and renderer updates.
ALTER TABLE project ADD COLUMN last_opened_at timestamptz;
