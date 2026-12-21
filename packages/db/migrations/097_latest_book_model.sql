ALTER TABLE project ALTER COLUMN pipeline_version SET DEFAULT 2;
ALTER TABLE project ADD COLUMN historical_archive boolean NOT NULL DEFAULT false;
CREATE TABLE project_history (
  project uuid PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  archived_project uuid NOT NULL UNIQUE REFERENCES project(id) ON DELETE CASCADE,
  conversion uuid REFERENCES place_day_conversion(id) ON DELETE SET NULL,
  source_revision integer NOT NULL,
  report jsonb NOT NULL,
  original_project jsonb NOT NULL,
  review_required boolean NOT NULL,
  reviewed_at timestamptz,
  prior_scene jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Move related historical records as a unit while keeping original memory IDs.
ALTER TABLE memory_asset ALTER CONSTRAINT memory_asset_memory_project_fkey DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE memory_asset ALTER CONSTRAINT memory_asset_project_asset_fkey DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE memory ALTER CONSTRAINT memory_trip_fk DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE clustering_exception ALTER CONSTRAINT clustering_exception_suggestion_project_fkey DEFERRABLE INITIALLY IMMEDIATE;

-- Preserve operational stops and existing consent. Historical release enrollment
-- no longer controls the product. Old settings remain only as migration input history.
INSERT INTO service_setting(key,value)
SELECT 'place_automatic_disabled',value FROM service_setting WHERE key='v2_automatic_disabled'
ON CONFLICT(key) DO UPDATE SET value=to_jsonb(service_setting.value='true'::jsonb OR excluded.value='true'::jsonb);
INSERT INTO service_setting(key,value)
SELECT 'context_grants_disabled',value FROM service_setting WHERE key='v23_context_grants_disabled'
ON CONFLICT(key) DO UPDATE SET value=to_jsonb(service_setting.value='true'::jsonb OR excluded.value='true'::jsonb);
INSERT INTO service_setting(key,value)
SELECT 'context_writes_disabled',to_jsonb(bool_or(value='true'::jsonb)) FROM service_setting
WHERE key IN ('v21_context_writes_disabled','v23_context_writes_disabled') HAVING count(*)>0
ON CONFLICT(key) DO UPDATE SET value=to_jsonb(service_setting.value='true'::jsonb OR excluded.value='true'::jsonb);
INSERT INTO service_setting(key,value)
SELECT 'place_vision_consented_owners',value FROM service_setting WHERE key='v2_vision_owners'
ON CONFLICT(key) DO NOTHING;

-- Keep old audit and attempt history. Stop obsolete jobs before the current worker starts.
UPDATE processing_task SET state='canceled',lease_token=NULL,lease_until=NULL,finished_at=now(),error=NULL
WHERE kind='group' AND state IN ('pending','running','blocked','failed');
UPDATE google_calendar_photo_place SET lease=NULL WHERE state='checking';
-- The file import replaces live Calendar. Retire the local OAuth secret without
-- revoking shared Google access or deleting the existing observation history.
DELETE FROM google_calendar_authorization;
UPDATE google_calendar_connection SET refresh_secret='retired',needs_reconnect=true;
