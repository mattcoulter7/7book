CREATE TABLE project_venue_relation (
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  first_id text NOT NULL CHECK (char_length(first_id) BETWEEN 1 AND 512),
  second_id text NOT NULL CHECK (char_length(second_id) BETWEEN 1 AND 512),
  relation text NOT NULL CHECK (relation IN ('same','different','uncertain')),
  reviewed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (project,first_id,second_id),
  CHECK (first_id <> second_id)
);

ALTER TABLE project ADD COLUMN reconcile_venues_at timestamptz;
ALTER TABLE memory ADD COLUMN venue_split_suppressed text;
CREATE INDEX project_reconcile_venues ON project(reconcile_venues_at,id) WHERE reconcile_venues_at IS NOT NULL;
UPDATE project p SET reconcile_venues_at=now()
WHERE NOT p.library_import AND EXISTS (SELECT 1 FROM memory m WHERE m.project=p.id AND m.included);
