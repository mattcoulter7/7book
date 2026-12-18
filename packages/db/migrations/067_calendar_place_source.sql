ALTER TABLE google_calendar_photo_place ADD COLUMN lookup_source text CHECK (lookup_source IN ('personal','geoapify'));
