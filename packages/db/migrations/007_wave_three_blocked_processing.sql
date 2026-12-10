ALTER TABLE processing_task DROP CONSTRAINT processing_task_state_check;
ALTER TABLE processing_task ADD CONSTRAINT processing_task_state_check
  CHECK (state IN ('pending','running','done','failed','blocked'));
CREATE INDEX processing_blocked_until ON processing_task(available_at) WHERE state='blocked';
