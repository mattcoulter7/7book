ALTER TABLE project ADD COLUMN conversion_draft boolean NOT NULL DEFAULT false;
CREATE TABLE place_day_conversion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL,
  source uuid NOT NULL,
  source_revision integer NOT NULL,
  draft uuid,
  state text NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','copying','preview','conflict','activated','rolled_back')),
  inventory jsonb NOT NULL,
  report jsonb NOT NULL,
  cursor integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source,source_revision),
  FOREIGN KEY(source,owner) REFERENCES project(id,owner) ON DELETE CASCADE,
  FOREIGN KEY(draft,owner) REFERENCES project(id,owner) ON DELETE CASCADE
);
CREATE TABLE place_day_conversion_mapping (
  conversion uuid NOT NULL REFERENCES place_day_conversion(id) ON DELETE CASCADE,
  old_memory uuid NOT NULL,
  new_memory uuid NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  PRIMARY KEY(conversion,old_memory,new_memory)
);