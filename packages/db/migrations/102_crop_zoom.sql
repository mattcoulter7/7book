ALTER TABLE memory_asset ADD COLUMN crop_zoom double precision NOT NULL DEFAULT 1 CHECK (crop_zoom BETWEEN 1 AND 2.4);
ALTER TABLE photo_editorial_intent ADD COLUMN crop_zoom double precision NOT NULL DEFAULT 1 CHECK (crop_zoom BETWEEN 1 AND 2.4);
