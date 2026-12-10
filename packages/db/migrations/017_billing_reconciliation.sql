ALTER TABLE billing_account ADD COLUMN reconcile_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE billing_account ADD COLUMN reconcile_lease uuid;
CREATE INDEX billing_reconcile_due ON billing_account(reconcile_at) WHERE stripe_customer IS NOT NULL;
