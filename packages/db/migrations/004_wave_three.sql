ALTER TABLE project ADD COLUMN library_import boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX one_library_import_per_owner ON project(owner) WHERE library_import;
ALTER TABLE upload_session ADD COLUMN relative_dir text NOT NULL DEFAULT '';
CREATE TABLE imported_sidecar (
  batch uuid NOT NULL REFERENCES import_batch(id) ON DELETE CASCADE,
  directory text NOT NULL,
  filename text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  asset uuid REFERENCES asset(id),
  PRIMARY KEY (batch,directory,filename)
);
CREATE TABLE imported_photo_name (
  batch uuid NOT NULL REFERENCES import_batch(id) ON DELETE CASCADE,
  directory text NOT NULL,
  filename text NOT NULL,
  asset uuid NOT NULL REFERENCES asset(id),
  PRIMARY KEY (batch,directory,filename,asset)
);
ALTER TABLE asset_metadata ADD COLUMN normalized jsonb NOT NULL DEFAULT '{}';
ALTER TABLE asset_metadata ADD COLUMN sidecars jsonb NOT NULL DEFAULT '{}';
ALTER TABLE asset_metadata ADD COLUMN corrections jsonb NOT NULL DEFAULT '{}';
ALTER TABLE memory ADD COLUMN context_note text NOT NULL DEFAULT '' CHECK (length(context_note)<=2600);
ALTER TABLE memory ADD COLUMN context_revision integer NOT NULL DEFAULT 1;
CREATE TABLE board_change (
  id uuid PRIMARY KEY,
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  owner uuid NOT NULL REFERENCES app_profile(id),
  before_state jsonb NOT NULL,
  after_revision integer NOT NULL,
  result jsonb NOT NULL,
  undone boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE processing_task ADD COLUMN generation integer NOT NULL DEFAULT 1;
ALTER TABLE processing_task ADD COLUMN accepted_generation integer;
ALTER TABLE processing_task ADD COLUMN max_attempts integer NOT NULL DEFAULT 5;
ALTER TABLE processing_task ADD COLUMN started_at timestamptz;
ALTER TABLE processing_task ADD COLUMN finished_at timestamptz;
CREATE TABLE workflow_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stage uuid NOT NULL REFERENCES processing_task(id) ON DELETE CASCADE,
  generation integer NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('stage.requested','stage.deadletter')),
  available_at timestamptz NOT NULL,
  published_at timestamptz,
  UNIQUE (stage,generation,event_type)
);
CREATE INDEX workflow_unpublished ON workflow_outbox(available_at,id) WHERE published_at IS NULL;
CREATE TABLE workflow_transition (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner uuid NOT NULL,
  project uuid,
  asset uuid,
  stage uuid NOT NULL,
  kind text NOT NULL,
  state text NOT NULL,
  attempt integer NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workflow_transition_owner ON workflow_transition(owner,id);

CREATE FUNCTION seven_task_generation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state='pending' AND (OLD.state<>'pending' OR OLD.available_at IS DISTINCT FROM NEW.available_at
      OR (OLD.dispatched_at IS NOT NULL AND NEW.dispatched_at IS NULL)) THEN
    NEW.generation=OLD.generation+1;
    NEW.accepted_generation=NULL;
  END IF;
  IF NEW.state='running' AND OLD.lease_token IS DISTINCT FROM NEW.lease_token THEN NEW.started_at=now(); END IF;
  IF NEW.state IN ('done','failed') AND OLD.state IS DISTINCT FROM NEW.state THEN NEW.finished_at=now(); END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER seven_task_generation BEFORE UPDATE ON processing_task FOR EACH ROW EXECUTE FUNCTION seven_task_generation();

CREATE FUNCTION seven_task_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; book uuid; photo uuid;
BEGIN
  IF NEW.kind NOT IN ('complete','prepare','group','vision','embedding','story') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.state=NEW.state AND OLD.generation=NEW.generation THEN RETURN NEW; END IF;
  IF NEW.state='pending' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.requested',NEW.available_at) ON CONFLICT DO NOTHING;
  ELSIF NEW.state='failed' THEN
    INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
      VALUES (NEW.id,NEW.generation,'stage.deadletter',now()) ON CONFLICT DO NOTHING;
  END IF;
  IF NEW.payload ? 'upload' THEN
    SELECT owner,project INTO actor,book FROM upload_session WHERE id=(NEW.payload->>'upload')::uuid;
  ELSIF NEW.payload ? 'draft' THEN
    SELECT p.owner,p.id INTO actor,book FROM memory_story_draft d JOIN memory m ON m.id=d.memory
      JOIN project p ON p.id=m.project WHERE d.id=(NEW.payload->>'draft')::uuid;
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
CREATE TRIGGER seven_task_event AFTER INSERT OR UPDATE ON processing_task FOR EACH ROW EXECUTE FUNCTION seven_task_event();
INSERT INTO workflow_outbox(stage,generation,event_type,available_at)
  SELECT id,generation,'stage.requested',available_at FROM processing_task
  WHERE state='pending' AND kind IN ('complete','prepare','group','vision','embedding','story') ON CONFLICT DO NOTHING;
