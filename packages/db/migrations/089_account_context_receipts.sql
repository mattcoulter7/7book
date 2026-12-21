-- Owner context is independent of photo upload batches and credit approval.
CREATE TABLE context_import_receipt (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  origin_project uuid REFERENCES project(id) ON DELETE SET NULL,
  expected_files integer NOT NULL CHECK (expected_files BETWEEN 1 AND 256),
  state text NOT NULL DEFAULT 'inspecting' CHECK (state IN ('inspecting','confirmed','active','canceled','failed')),
  consent jsonb,
  confirmed_at timestamptz,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,owner),
  CHECK ((consent IS NULL)=(confirmed_at IS NULL))
);
CREATE INDEX context_receipt_owner ON context_import_receipt(owner,created_at DESC,id);

CREATE TABLE context_import_file (
  id uuid PRIMARY KEY,
  receipt uuid NOT NULL,
  owner uuid NOT NULL,
  name text NOT NULL,
  bytes bigint NOT NULL CHECK (bytes>0),
  state text NOT NULL DEFAULT 'transferring' CHECK (state IN ('transferring','inspected','unsupported','expired','canceled')),
  fingerprint text,
  inspection jsonb,
  summary jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(receipt,owner) REFERENCES context_import_receipt(id,owner) ON DELETE CASCADE
);
CREATE INDEX context_file_receipt ON context_import_file(receipt,id);
CREATE INDEX context_file_pending ON context_import_file(created_at,id) WHERE state='transferring';

ALTER TABLE context_import ADD COLUMN consent_receipt uuid REFERENCES context_import_receipt(id) ON DELETE SET NULL;
ALTER TABLE context_import ADD COLUMN consent_version text;
ALTER TABLE context_import ADD COLUMN confirmed_at timestamptz;

-- Changed source generations invalidate pre-activation reads even when an older
-- resolver saw no applicable source or the new asset had not yet committed.
CREATE TABLE context_owner_epoch (
  owner uuid PRIMARY KEY REFERENCES app_profile(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision>=0)
);

CREATE TABLE context_receipt_window (
  receipt uuid NOT NULL REFERENCES context_import_receipt(id) ON DELETE CASCADE,
  window_id uuid NOT NULL REFERENCES place_resolution_window(id) ON DELETE CASCADE,
  requested_version bigint NOT NULL,
  PRIMARY KEY(receipt,window_id)
);
CREATE INDEX context_receipt_window_reverse ON context_receipt_window(window_id,requested_version,receipt);

CREATE TABLE context_receipt_delta (
  receipt uuid NOT NULL REFERENCES context_import_receipt(id) ON DELETE CASCADE,
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  project uuid REFERENCES project(id) ON DELETE CASCADE,
  before_place uuid,
  after_place uuid,
  UNIQUE NULLS NOT DISTINCT(receipt,asset,project)
);
CREATE INDEX context_receipt_delta_read ON context_receipt_delta(receipt,project,asset);

CREATE INDEX capture_owner_point ON photo_capture_fact(owner,latitude,longitude,asset) WHERE latitude IS NOT NULL;
CREATE INDEX context_override_day ON photo_place_decision(owner,capture_day,asset,project) WHERE capture_override;
CREATE INDEX context_override_instant ON photo_place_decision(owner,capture_instant,asset,project) WHERE capture_override;

ALTER TABLE processing_task DROP CONSTRAINT processing_task_kind_check;
ALTER TABLE processing_task ADD CONSTRAINT processing_task_kind_check
  CHECK(kind IN ('prepare','embedding','vision','group','suggest','export','complete','story','orientation','resolve_places','context_import'));

-- Extend the existing outbox and transition stream for owner-only imports.
CREATE OR REPLACE FUNCTION seven_task_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; book uuid; photo uuid;
BEGIN
  IF NEW.kind NOT IN ('complete','prepare','group','vision','embedding','story','suggest','orientation','resolve_places','context_import') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.state=NEW.state AND OLD.generation=NEW.generation THEN RETURN NEW; END IF;
  IF NEW.state='pending' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.requested',NEW.available_at) ON CONFLICT DO NOTHING;
  ELSIF NEW.state='failed' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.deadletter',now()) ON CONFLICT DO NOTHING;
  END IF;
  IF NEW.kind='context_import' THEN
    SELECT owner,origin_project INTO actor,book FROM context_import_receipt WHERE id=(NEW.payload->>'receipt')::uuid;
  ELSIF NEW.kind='resolve_places' THEN
    SELECT owner,project INTO actor,book FROM place_resolution_window WHERE id=(NEW.payload->>'window')::uuid;
  ELSIF NEW.payload ? 'upload' THEN
    SELECT owner,project INTO actor,book FROM upload_session WHERE id=(NEW.payload->>'upload')::uuid;
  ELSIF NEW.payload ? 'draft' THEN
    SELECT p.owner,p.id INTO actor,book FROM memory_story_draft d JOIN memory m ON m.id=d.memory
      JOIN project p ON p.id=m.project WHERE d.id=(NEW.payload->>'draft')::uuid;
  ELSIF NEW.kind='suggest' AND NEW.payload ? 'snapshot' THEN
    SELECT owner,id INTO actor,book FROM project WHERE id=(NEW.payload->>'project')::uuid;
  ELSIF NEW.payload ? 'asset' THEN
    photo=(NEW.payload->>'asset')::uuid;
    SELECT owner INTO actor FROM asset WHERE id=photo;
    book=(NEW.payload->>'project')::uuid;
  END IF;
  IF actor IS NOT NULL THEN
    INSERT INTO workflow_transition(owner,project,asset,stage,kind,state,attempt)
      VALUES (actor,book,photo,NEW.id,NEW.kind,NEW.state,NEW.attempt);
  END IF;
  RETURN NEW;
END; $$;
