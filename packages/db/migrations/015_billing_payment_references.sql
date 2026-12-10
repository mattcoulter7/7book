CREATE TABLE billing_payment (
  payment_intent text PRIMARY KEY,
  owner uuid NOT NULL REFERENCES billing_account(owner),
  lot_source text NOT NULL,
  invoice text NOT NULL UNIQUE,
  amount integer NOT NULL CHECK (amount > 0),
  credits integer NOT NULL CHECK (credits > 0),
  FOREIGN KEY (owner,lot_source) REFERENCES credit_lot(owner,source)
);

CREATE TABLE billing_dispute (
  dispute text PRIMARY KEY,
  owner uuid NOT NULL REFERENCES billing_account(owner),
  status text NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now()
);
