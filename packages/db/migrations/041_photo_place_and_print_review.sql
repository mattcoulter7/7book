ALTER TABLE memory ADD COLUMN google_place_id text CHECK (length(google_place_id) BETWEEN 1 AND 512);
ALTER TABLE asset ADD COLUMN original_missing boolean NOT NULL DEFAULT false;
