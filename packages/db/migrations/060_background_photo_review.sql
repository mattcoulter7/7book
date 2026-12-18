ALTER TABLE book_suggestion_preference DROP CONSTRAINT book_suggestion_preference_type_check;
ALTER TABLE book_suggestion_preference ADD CHECK (type IN ('gps','calendar','place','date','rotation','move'));

CREATE TABLE photo_review_scan (
  project uuid PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  scanned_at timestamptz NOT NULL,
  revision integer NOT NULL
);

CREATE TABLE photo_review_lookup (
  key text PRIMARY KEY,
  request jsonb NOT NULL,
  results jsonb,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease uuid,
  lease_until timestamptz
);
CREATE INDEX photo_review_lookup_pending ON photo_review_lookup(available_at) WHERE results IS NULL;

CREATE TABLE photo_review_candidate (
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  key text NOT NULL,
  type text NOT NULL,
  card jsonb NOT NULL,
  lookup text REFERENCES photo_review_lookup(key),
  available_at timestamptz DEFAULT now(),
  PRIMARY KEY(project,asset,key)
);
CREATE INDEX photo_review_candidate_pending ON photo_review_candidate(available_at) WHERE available_at IS NOT NULL;

ALTER TABLE board_change ADD COLUMN suggestion_automatic boolean NOT NULL DEFAULT false;
ALTER TABLE photo_review_rotation_undo ADD COLUMN automatic boolean NOT NULL DEFAULT false;

CREATE TABLE photo_review_undo_task (
  project uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('board','rotation')),
  change uuid NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project,kind,change)
);

UPDATE processing_task SET state='canceled',lease_until=NULL,lease_token=NULL
WHERE kind='orientation' AND state IN ('pending','running','blocked');

UPDATE geoapify_cache SET expires_at=greatest(expires_at,now()+interval '180 days');
