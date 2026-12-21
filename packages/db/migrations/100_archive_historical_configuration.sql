-- Preserve the exact prior configuration as upgrade history, outside the current
-- operational settings. 097 already migrated each retained pause and explicit
-- vision consent; enrollment and the old Calendar selector have no successors.
CREATE TABLE historical_service_setting (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);
WITH retired AS (
  DELETE FROM service_setting WHERE key IN (
    'v2_enabled_owners', 'v2_new_books_disabled', 'v2_automatic_disabled', 'v2_vision_owners',
    'v21_calendar_file_only', 'v21_context_writes_disabled',
    'v23_context_grants_disabled', 'v23_context_writes_disabled'
  ) RETURNING key,value
)
INSERT INTO historical_service_setting(key,value) SELECT key,value FROM retired;
