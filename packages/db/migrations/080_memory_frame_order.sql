-- Optional explicit frame order survives automatic curation of the same visit.
-- Legacy memories and untouched v2 memories retain their existing ordering.
ALTER TABLE memory ADD COLUMN frame_order uuid[] NOT NULL DEFAULT '{}';
