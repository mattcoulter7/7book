CREATE TABLE geoapify_usage (
  day date PRIMARY KEY,
  credits integer NOT NULL CHECK (credits BETWEEN 1 AND 3000),
  last_request timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE geoapify_cache (
  key text PRIMARY KEY,
  result jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX geoapify_cache_expiry ON geoapify_cache(expires_at);
