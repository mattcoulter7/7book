ALTER TABLE app_profile ADD COLUMN verified_email text;

CREATE TABLE billing_account (
  owner uuid PRIMARY KEY REFERENCES app_profile(id),
  stripe_customer text UNIQUE,
  frozen boolean NOT NULL DEFAULT false,
  last_active_at timestamptz NOT NULL DEFAULT now(),
  inactive_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE policy_acceptance (
  owner uuid NOT NULL REFERENCES app_profile(id),
  version text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner,version)
);

CREATE TABLE plan_catalog_version (
  price_id text PRIMARY KEY,
  livemode boolean NOT NULL,
  kind text NOT NULL CHECK (kind IN ('plus','pack')),
  currency text NOT NULL CHECK (currency = 'aud'),
  amount integer NOT NULL CHECK (amount > 0),
  credits integer NOT NULL CHECK (credits > 0),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subscription_projection (
  stripe_subscription text PRIMARY KEY,
  owner uuid NOT NULL REFERENCES billing_account(owner),
  price_id text NOT NULL REFERENCES plan_catalog_version(price_id),
  status text NOT NULL,
  period_end timestamptz,
  cancels_at timestamptz,
  observed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_owner_status ON subscription_projection(owner,status);

CREATE TABLE purchase_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES billing_account(owner),
  price_id text NOT NULL REFERENCES plan_catalog_version(price_id),
  kind text NOT NULL CHECK (kind IN ('plus','pack')),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','paid','closed','refunded')),
  checkout_session text UNIQUE,
  payment_intent text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_open_checkout ON purchase_order(owner,kind) WHERE state='pending';

CREATE TABLE stripe_event_inbox (
  account text NOT NULL,
  livemode boolean NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  object_id text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','done','dead')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease uuid,
  lease_until timestamptz,
  error_code text,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account,livemode,event_id)
);
CREATE INDEX stripe_event_pending ON stripe_event_inbox(available_at) WHERE state='pending';

CREATE TABLE credit_lot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES billing_account(owner),
  kind text NOT NULL CHECK (kind IN ('free','plus','pack','adjustment')),
  source text NOT NULL,
  granted integer NOT NULL CHECK (granted > 0),
  available integer NOT NULL CHECK (available >= 0),
  reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  consumed integer NOT NULL DEFAULT 0 CHECK (consumed >= 0),
  retired integer NOT NULL DEFAULT 0 CHECK (retired >= 0),
  effective_at timestamptz NOT NULL,
  expires_at timestamptz,
  UNIQUE (owner,source),
  UNIQUE (id,owner),
  CHECK (granted = available + reserved + consumed + retired)
);
CREATE INDEX credit_lots_spendable ON credit_lot(owner,expires_at,effective_at) WHERE available>0;

CREATE TABLE credit_reservation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES billing_account(owner),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','consumed','released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,owner)
);

CREATE TABLE credit_entry (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner uuid NOT NULL REFERENCES billing_account(owner),
  lot uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('grant','reserve','consume','release','expire','reverse')),
  amount integer NOT NULL CHECK (amount > 0),
  business_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner,business_key),
  FOREIGN KEY (lot,owner) REFERENCES credit_lot(id,owner)
);

CREATE TABLE credit_allocation (
  reservation uuid PRIMARY KEY,
  owner uuid NOT NULL,
  lot uuid NOT NULL,
  FOREIGN KEY (reservation,owner) REFERENCES credit_reservation(id,owner),
  FOREIGN KEY (lot,owner) REFERENCES credit_lot(id,owner)
);

CREATE TABLE photo_processing_request (
  owner uuid NOT NULL REFERENCES billing_account(owner),
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  generation text NOT NULL,
  state text NOT NULL CHECK (state IN ('waiting','reserved','consumed','failed')),
  reservation uuid,
  checksum text NOT NULL,
  vision_done boolean NOT NULL DEFAULT false,
  embedding_done boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner,asset,generation),
  FOREIGN KEY (reservation,owner) REFERENCES credit_reservation(id,owner)
);
CREATE INDEX credit_waiting_photos ON photo_processing_request(owner,created_at) WHERE state='waiting';

CREATE TABLE usage_daily (
  owner uuid NOT NULL REFERENCES billing_account(owner),
  day date NOT NULL,
  kind text NOT NULL,
  count integer NOT NULL CHECK (count >= 0),
  PRIMARY KEY (owner,day,kind)
);

CREATE TABLE provider_usage_daily (
  day date NOT NULL,
  kind text NOT NULL,
  count integer NOT NULL CHECK (count >= 0),
  PRIMARY KEY (day,kind)
);

CREATE TABLE notification_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner uuid NOT NULL REFERENCES app_profile(id),
  kind text NOT NULL,
  business_key text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  UNIQUE (owner,business_key)
);
CREATE INDEX notification_owner_feed ON notification_event(owner,id DESC);

CREATE TABLE notification_delivery (
  event bigint PRIMARY KEY REFERENCES notification_event(id),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','dead')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease uuid,
  lease_until timestamptz
);

CREATE TABLE account_data_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES app_profile(id),
  kind text NOT NULL CHECK (kind IN ('export','close')),
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','canceled','completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  execute_after timestamptz NOT NULL,
  completed_at timestamptz
);
CREATE UNIQUE INDEX one_open_data_request ON account_data_request(owner,kind) WHERE state='requested';
