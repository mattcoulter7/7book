-- Preserve and fence pending tasks for the retired prompt/schema. The migration
-- runner resumes only previously approved, unassessed work using the current model.
CREATE TABLE historical_assessment_upgrade (
  task uuid PRIMARY KEY REFERENCES processing_task(id) ON DELETE CASCADE,
  original_task jsonb NOT NULL,
  outcome text,
  completed_at timestamptz
);
INSERT INTO historical_assessment_upgrade(task,original_task)
SELECT id,to_jsonb(t) FROM processing_task t WHERE kind='vision'
  AND input_key LIKE '%:editorial-prompt1:schema2:prep%'
  AND state IN ('pending','running','blocked','failed');
UPDATE processing_task t SET state='canceled',finished_at=now(),lease_until=NULL,lease_token=NULL,
  error='Previous assessment task retired' FROM historical_assessment_upgrade retired WHERE t.id=retired.task;
