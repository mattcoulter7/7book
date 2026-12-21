-- Optional owner-authorised context for the existing place-day pipeline.
ALTER TABLE upload_session ADD COLUMN context_scope text CHECK (context_scope IN ('batch','book','library'));
ALTER TABLE upload_session ADD COLUMN context_target uuid;
ALTER TABLE upload_session ADD COLUMN context_activity boolean NOT NULL DEFAULT false;
ALTER TABLE upload_session ADD COLUMN context_result jsonb;
ALTER TABLE upload_session ADD CHECK (context_scope IS NOT NULL OR (context_target IS NULL AND NOT context_activity));

CREATE TABLE context_import (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('batch','book','library')),
  project uuid,
  batch uuid,
  product text NOT NULL CHECK (product IN ('timeline','calendar','reservations','saved','places','mymaps','aliases','maps-activity')),
  source_key text NOT NULL,
  fingerprint text NOT NULL,
  parser_version integer NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','removed')),
  format text NOT NULL,
  coverage_start timestamptz,
  coverage_end timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project,owner) REFERENCES project(id,owner) ON DELETE CASCADE,
  FOREIGN KEY (batch,owner) REFERENCES import_batch(id,owner) ON DELETE CASCADE,
  UNIQUE (id,owner),
  UNIQUE NULLS NOT DISTINCT (owner,scope,project,batch,product,source_key),
  CHECK ((scope='book' AND project IS NOT NULL AND batch IS NULL) OR
    (scope='batch' AND batch IS NOT NULL AND project IS NULL) OR
    (scope='library' AND batch IS NULL AND project IS NULL))
);
CREATE INDEX context_import_scope ON context_import(owner,scope,project,batch) WHERE state='active';

CREATE TABLE context_observation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL,
  source uuid NOT NULL,
  record_key text NOT NULL,
  revision bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('stop','sample','movement','plan','reservation','saved','site','alias','direction')),
  start_at timestamptz,
  end_at timestamptz,
  precision text NOT NULL CHECK (precision IN ('instant','interval','floating','date','untimed')),
  latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude BETWEEN -180 AND 180),
  radius double precision CHECK (radius>=0 AND radius<=100000),
  name text,
  address text,
  device text,
  status text NOT NULL CHECK (status IN ('active','cancelled')),
  origin_group text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  FOREIGN KEY(source,owner) REFERENCES context_import(id,owner) ON DELETE CASCADE,
  UNIQUE(source,record_key),
  CHECK ((latitude IS NULL)=(longitude IS NULL)),
  CHECK (end_at IS NULL OR (start_at IS NOT NULL AND end_at>=start_at))
);
CREATE INDEX context_observation_time ON context_observation(owner,start_at,end_at);
CREATE INDEX context_observation_name ON context_observation(owner,lower(name)) WHERE name IS NOT NULL;
CREATE INDEX context_observation_point ON context_observation(owner,latitude,longitude) WHERE latitude IS NOT NULL;
CREATE INDEX context_origin ON context_observation(owner,origin_group);

CREATE TABLE context_decision_dependency (
  decision uuid NOT NULL REFERENCES photo_place_decision(id) ON DELETE CASCADE,
  observation uuid NOT NULL REFERENCES context_observation(id) ON DELETE CASCADE,
  PRIMARY KEY(decision,observation)
);
CREATE INDEX context_dependency_reverse ON context_decision_dependency(observation,decision);
