CREATE TABLE photo_review_dismissal (
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  suggestion text NOT NULL,
  PRIMARY KEY (project, asset, suggestion)
);

ALTER TABLE asset ADD COLUMN visual_revision integer NOT NULL DEFAULT 1;
ALTER TABLE asset ADD COLUMN visual_transform jsonb;

ALTER TABLE project ADD COLUMN pick_count integer NOT NULL DEFAULT 7 CHECK (pick_count BETWEEN 1 AND 7);
UPDATE project p SET pick_count=counts.pick_count
FROM (SELECT project,mode() WITHIN GROUP (ORDER BY pick_count DESC) AS pick_count FROM memory GROUP BY project) counts
WHERE p.id=counts.project;

ALTER TABLE memory_curation ADD COLUMN ballots jsonb NOT NULL DEFAULT '[]';
