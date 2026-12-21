-- Keep a previously activated conversion as its own current book. The original
-- can be migrated independently without using or replacing that book.
ALTER TABLE place_day_conversion ADD COLUMN purpose text NOT NULL DEFAULT 'preview' CHECK (purpose IN ('preview','migration'));
ALTER TABLE place_day_conversion DROP CONSTRAINT place_day_conversion_source_source_revision_key;
ALTER TABLE place_day_conversion ADD CONSTRAINT place_day_conversion_source_revision_purpose_key UNIQUE (source,source_revision,purpose);

-- Persist the owners requiring migration until their legacy explicit library choices
-- have been restored. Conversion and library choice backfills may resume independently.
CREATE TABLE historical_library_choice_upgrade (
  owner uuid PRIMARY KEY REFERENCES app_profile(id) ON DELETE CASCADE,
  completed_at timestamptz
);
INSERT INTO historical_library_choice_upgrade(owner) SELECT DISTINCT owner FROM project WHERE pipeline_version=1 AND NOT historical_archive;
