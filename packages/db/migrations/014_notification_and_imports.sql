ALTER TABLE notification_delivery ADD COLUMN recipient text;
ALTER TABLE notification_delivery ADD COLUMN sent_at timestamptz;
ALTER TABLE notification_delivery ADD COLUMN provider_id text;
ALTER TABLE notification_delivery DROP CONSTRAINT notification_delivery_state_check;
ALTER TABLE notification_delivery ADD CONSTRAINT notification_delivery_state_check CHECK (state IN ('pending','sent','dead','suppressed'));
CREATE INDEX notification_delivery_due ON notification_delivery(available_at) WHERE state='pending';

ALTER TABLE upload_session DROP CONSTRAINT upload_session_bytes_check;
ALTER TABLE upload_session ADD CONSTRAINT upload_session_bytes_check CHECK (
  bytes BETWEEN 1 AND 104857600 OR (lower(name) LIKE '%.zip' AND bytes BETWEEN 1 AND 5368709120)
);

CREATE TABLE archive_import_entry (
  archive uuid NOT NULL REFERENCES upload_session(id) ON DELETE CASCADE,
  path text NOT NULL,
  owner uuid NOT NULL REFERENCES app_profile(id),
  upload uuid NOT NULL DEFAULT gen_random_uuid(),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','queued','skipped')),
  PRIMARY KEY (archive,path),
  UNIQUE (upload)
);
