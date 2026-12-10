ALTER TABLE processing_task DROP CONSTRAINT processing_task_kind_check;
ALTER TABLE processing_task ADD CONSTRAINT processing_task_kind_check
  CHECK (kind IN ('prepare','embedding','vision','group','suggest','export','complete','story'));

ALTER TABLE project ADD COLUMN cover_asset uuid;
ALTER TABLE project ADD COLUMN cover_focal_x double precision NOT NULL DEFAULT 0.5 CHECK (cover_focal_x BETWEEN 0 AND 1);
ALTER TABLE project ADD COLUMN cover_focal_y double precision NOT NULL DEFAULT 0.5 CHECK (cover_focal_y BETWEEN 0 AND 1);
ALTER TABLE project ADD FOREIGN KEY (id,cover_asset) REFERENCES project_asset(project,asset) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE memory ADD COLUMN selection_accepted boolean NOT NULL DEFAULT false;
ALTER TABLE export_job ADD COLUMN lease_token uuid;
ALTER TABLE export_job ADD COLUMN lease_until timestamptz;
ALTER TABLE export_job ADD COLUMN attempt integer NOT NULL DEFAULT 0;
UPDATE memory m SET selection_accepted=true WHERE EXISTS (SELECT 1 FROM selection_item s WHERE s.memory=m.id);

CREATE TABLE memory_story_draft (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  memory uuid NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  context text NOT NULL,
  input jsonb NOT NULL,
  output jsonb,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ready','cancelled','failed','applied')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX memory_story_latest ON memory_story_draft(memory, created_at DESC);

CREATE INDEX processing_task_asset ON processing_task ((payload->>'asset'),kind) WHERE kind IN ('prepare','embedding','vision');
CREATE INDEX project_asset_by_asset ON project_asset(asset,project) WHERE included;
CREATE INDEX asset_library ON asset(owner,created_at DESC,id DESC) WHERE deleted_at IS NULL AND state='ready';
CREATE INDEX memory_project_position ON memory(project,position,id);

INSERT INTO processing_task(kind,input_key,payload)
SELECT 'group', pa.project || ':' || pa.asset, jsonb_build_object('project',pa.project,'asset',pa.asset)
FROM project_asset pa JOIN asset a ON a.id=pa.asset
WHERE pa.included AND a.state='ready' AND a.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM memory_asset ma WHERE ma.project=pa.project AND ma.asset=pa.asset)
ON CONFLICT (kind,input_key) DO NOTHING;
