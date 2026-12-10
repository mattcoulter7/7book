ALTER TABLE processing_task DROP CONSTRAINT processing_task_state_check;
ALTER TABLE processing_task ADD CONSTRAINT processing_task_state_check
  CHECK (state IN ('pending','running','done','failed','blocked','canceled'));
ALTER TABLE asset ADD COLUMN processing_canceled_at timestamptz;
ALTER TABLE upload_session ADD COLUMN asset uuid REFERENCES asset(id) ON DELETE SET NULL;
ALTER TABLE upload_session ADD COLUMN started_processing boolean NOT NULL DEFAULT false;
CREATE TABLE canceled_transfer (
  id uuid NOT NULL,
  owner uuid NOT NULL,
  project uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner,id),
  FOREIGN KEY (project,owner) REFERENCES project(id,owner) ON DELETE CASCADE
);
CREATE INDEX canceled_transfer_created ON canceled_transfer(created_at);
CREATE INDEX photo_processing_recent_success ON processing_task(finished_at) WHERE state='done' AND kind IN ('vision','embedding');
