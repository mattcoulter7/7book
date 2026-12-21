ALTER TABLE place_day_conversion ADD COLUMN reviewed_report_hash text;
ALTER TABLE place_day_conversion ADD COLUMN reviewed_draft_revision integer;
ALTER TABLE place_day_conversion ADD COLUMN reviewed_at timestamptz;