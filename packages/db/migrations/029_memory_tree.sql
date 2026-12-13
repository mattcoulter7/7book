CREATE TABLE memory_trip (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  title_confirmed boolean NOT NULL DEFAULT false,
  source text NOT NULL CHECK (source IN ('time','place')),
  UNIQUE (id,project)
);

ALTER TABLE memory ADD COLUMN trip uuid;
ALTER TABLE memory ADD COLUMN trip_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE memory ADD COLUMN grouping text CHECK (grouping IN ('time','place','similarity','manual','uncertain'));
ALTER TABLE memory ADD CONSTRAINT memory_trip_fk FOREIGN KEY (trip,project) REFERENCES memory_trip(id,project);
CREATE INDEX memory_by_trip ON memory(trip,project) WHERE trip IS NOT NULL;
