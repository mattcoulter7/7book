CREATE TABLE photo_review_rotation_undo (
  id uuid PRIMARY KEY,
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  visual_revision integer NOT NULL,
  prior_transform jsonb,
  undone boolean NOT NULL DEFAULT false
);
