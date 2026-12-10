CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE app_profile (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL,
  subject text NOT NULL,
  display_name text NOT NULL,
  timezone text NOT NULL DEFAULT 'UTC',
  onboarded boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  is_owner boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject)
);
CREATE UNIQUE INDEX one_owner ON app_profile(is_owner) WHERE is_owner;
CREATE TABLE "user" (
  id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, "emailVerified" boolean NOT NULL,
  image text, "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL
);
CREATE TABLE session (
  id text PRIMARY KEY, token text NOT NULL UNIQUE, "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "expiresAt" timestamptz NOT NULL, "ipAddress" text, "userAgent" text,
  "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL
);
CREATE INDEX session_by_user ON session("userId");
CREATE TABLE account (
  id text PRIMARY KEY, "accountId" text NOT NULL, "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "accessToken" text, "refreshToken" text, "idToken" text,
  "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, scope text, password text,
  "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL
);
CREATE TABLE verification (
  id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL,
  "expiresAt" timestamptz NOT NULL, "createdAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL
);
CREATE TABLE service_setting (key text PRIMARY KEY, value jsonb NOT NULL);
CREATE TABLE project (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  timezone text NOT NULL,
  timezone_confirmed boolean NOT NULL DEFAULT false,
  style text NOT NULL DEFAULT '7book-v1',
  size text NOT NULL DEFAULT '10x8',
  map boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, owner)
);
CREATE TABLE import_batch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project uuid NOT NULL,
  owner uuid NOT NULL,
  client_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (project, client_key),
  UNIQUE (id, project, owner),
  FOREIGN KEY (project, owner) REFERENCES project(id, owner) ON DELETE CASCADE
);
CREATE TABLE upload_session (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL,
  project uuid NOT NULL,
  batch uuid NOT NULL,
  name text NOT NULL,
  bytes bigint NOT NULL CHECK (bytes BETWEEN 1 AND 104857600),
  state text NOT NULL DEFAULT 'transferring' CHECK (state IN ('transferring','uploaded','excluded')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (batch, project, owner) REFERENCES import_batch(id, project, owner) ON DELETE CASCADE
);
CREATE TABLE asset (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id),
  sha256 text NOT NULL,
  original_key text NOT NULL,
  bytes bigint NOT NULL,
  name text NOT NULL,
  mime text,
  width integer,
  height integer,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','ready','failed')),
  issue text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, owner),
  UNIQUE (owner, sha256)
);
CREATE TABLE asset_metadata (
  asset uuid PRIMARY KEY REFERENCES asset(id) ON DELETE CASCADE,
  extractor_version integer NOT NULL,
  raw jsonb NOT NULL,
  technical jsonb NOT NULL
);
CREATE TABLE asset_derivative (
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  purpose text NOT NULL,
  preprocess_version integer NOT NULL DEFAULT 1,
  storage_key text NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  checksum text NOT NULL,
  PRIMARY KEY (asset, purpose, preprocess_version)
);
CREATE TABLE asset_analysis (
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  kind text NOT NULL,
  version text NOT NULL,
  input_checksum text NOT NULL,
  result jsonb NOT NULL,
  elapsed_ms integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (asset, kind, version, input_checksum)
);
CREATE TABLE asset_embedding (
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  space text NOT NULL,
  preprocess_version integer NOT NULL,
  input_checksum text NOT NULL,
  embedding vector(768) NOT NULL,
  PRIMARY KEY (asset, space, preprocess_version, input_checksum)
);
CREATE TABLE project_asset (
  project uuid NOT NULL,
  owner uuid NOT NULL,
  asset uuid NOT NULL,
  included boolean NOT NULL DEFAULT true,
  overrides jsonb NOT NULL DEFAULT '{}',
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project, asset),
  FOREIGN KEY (project, owner) REFERENCES project(id, owner) ON DELETE CASCADE,
  FOREIGN KEY (asset, owner) REFERENCES asset(id, owner)
);
CREATE TABLE memory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  position integer NOT NULL,
  title text NOT NULL DEFAULT 'Untitled memory',
  description text NOT NULL DEFAULT '',
  location text NOT NULL DEFAULT '',
  location_confirmed boolean NOT NULL DEFAULT false,
  latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude BETWEEN -180 AND 180),
  start_date date,
  end_date date,
  accent smallint NOT NULL DEFAULT 0,
  included boolean NOT NULL DEFAULT true,
  protected boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  membership_revision integer NOT NULL DEFAULT 1,
  selection_revision integer NOT NULL DEFAULT 1,
  stack_revision integer NOT NULL DEFAULT 1,
  proposal jsonb,
  hero uuid,
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date),
  UNIQUE (id, project)
);
CREATE TABLE memory_asset (
  memory uuid NOT NULL,
  project uuid NOT NULL,
  asset uuid NOT NULL,
  provenance text NOT NULL,
  stack uuid NOT NULL,
  excluded boolean NOT NULL DEFAULT false,
  focal_x double precision NOT NULL DEFAULT 0.5 CHECK (focal_x BETWEEN 0 AND 1),
  focal_y double precision NOT NULL DEFAULT 0.5 CHECK (focal_y BETWEEN 0 AND 1),
  PRIMARY KEY (memory, asset),
  UNIQUE (project, asset),
  UNIQUE (memory, asset, stack),
  FOREIGN KEY (memory, project) REFERENCES memory(id, project) ON DELETE CASCADE,
  FOREIGN KEY (project, asset) REFERENCES project_asset(project, asset) ON DELETE CASCADE
);
CREATE TABLE selection_item (
  memory uuid NOT NULL,
  asset uuid NOT NULL,
  stack uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 7),
  pinned boolean NOT NULL DEFAULT false,
  PRIMARY KEY (memory, asset),
  UNIQUE (memory, stack),
  UNIQUE (memory, position),
  FOREIGN KEY (memory, asset, stack) REFERENCES memory_asset(memory, asset, stack) ON UPDATE CASCADE ON DELETE CASCADE
);
ALTER TABLE memory ADD FOREIGN KEY (id, hero) REFERENCES selection_item(memory, asset) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE selection_history (
  memory uuid NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  membership_revision integer NOT NULL,
  stack_revision integer NOT NULL,
  snapshot jsonb NOT NULL,
  PRIMARY KEY (memory, revision)
);
CREATE TABLE stack_override (
  memory uuid NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  left_asset uuid NOT NULL,
  right_asset uuid NOT NULL,
  together boolean NOT NULL,
  CHECK (left_asset < right_asset),
  PRIMARY KEY (memory, left_asset, right_asset),
  FOREIGN KEY (memory, left_asset) REFERENCES memory_asset(memory, asset) ON DELETE CASCADE,
  FOREIGN KEY (memory, right_asset) REFERENCES memory_asset(memory, asset) ON DELETE CASCADE
);
CREATE TABLE manual_review (
  memory uuid NOT NULL REFERENCES memory(id) ON DELETE CASCADE,
  membership_revision integer NOT NULL,
  stack_revision integer NOT NULL,
  selection_revision integer NOT NULL,
  bypassed jsonb NOT NULL,
  reviewer uuid NOT NULL REFERENCES app_profile(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (memory, membership_revision, stack_revision, selection_revision)
);
CREATE TABLE clustering_exception (
  project uuid NOT NULL,
  asset uuid NOT NULL,
  reasons text[] NOT NULL,
  suggestion uuid,
  resolution jsonb,
  PRIMARY KEY (project, asset),
  FOREIGN KEY (project, asset) REFERENCES project_asset(project, asset) ON DELETE CASCADE,
  FOREIGN KEY (suggestion, project) REFERENCES memory(id, project) ON DELETE SET NULL (suggestion)
);
CREATE TABLE processing_task (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('prepare','embedding','vision','group','suggest','export','complete')),
  input_key text NOT NULL,
  payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','running','done','failed')),
  attempt integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz,
  lease_until timestamptz,
  lease_token uuid,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, input_key)
);
CREATE INDEX tasks_dispatch ON processing_task(kind,available_at) WHERE state IN ('pending','running');
CREATE TABLE project_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_event_replay ON project_event(project,id);
CREATE TABLE book_snapshot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project uuid NOT NULL,
  owner uuid NOT NULL,
  revision integer NOT NULL,
  content_hash text NOT NULL,
  scene jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, owner),
  UNIQUE (project, content_hash),
  FOREIGN KEY (project, owner) REFERENCES project(id, owner) ON DELETE CASCADE
);
CREATE TABLE snapshot_asset (
  snapshot uuid NOT NULL,
  owner uuid NOT NULL,
  asset uuid NOT NULL,
  PRIMARY KEY (snapshot, asset),
  FOREIGN KEY (snapshot, owner) REFERENCES book_snapshot(id, owner) ON DELETE CASCADE,
  FOREIGN KEY (asset, owner) REFERENCES asset(id, owner)
);
CREATE TABLE export_job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot uuid NOT NULL,
  project uuid NOT NULL,
  owner uuid NOT NULL,
  request_key text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','running','done','failed')),
  artifact jsonb,
  issue text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  FOREIGN KEY (snapshot, owner) REFERENCES book_snapshot(id, owner) ON DELETE CASCADE,
  FOREIGN KEY (project, owner) REFERENCES project(id, owner) ON DELETE CASCADE,
  UNIQUE (project, request_key)
);
CREATE TABLE audit_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner uuid NOT NULL REFERENCES app_profile(id),
  kind text NOT NULL,
  target uuid,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE idempotency (
  owner uuid NOT NULL REFERENCES app_profile(id) ON DELETE CASCADE,
  scope text NOT NULL,
  key text NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (owner,scope,key)
);
