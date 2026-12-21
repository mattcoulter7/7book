ALTER TABLE project ADD COLUMN place_audited_at timestamptz;
ALTER TABLE project ADD COLUMN place_audit_cursor uuid;
ALTER TABLE photo_editorial_intent ADD COLUMN pick_position integer CHECK (pick_position BETWEEN 1 AND 7);
CREATE INDEX v2_project_audit ON project(place_audited_at,id) WHERE pipeline_version=2 AND archived_at IS NULL;