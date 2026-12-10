CREATE INDEX photo_processing_completion_by_asset ON processing_task((payload->>'asset'),kind)
  WHERE state='done' AND kind IN ('vision','embedding');
