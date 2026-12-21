-- Dismissal is tied to the candidate evidence set, not a transient UI revision.
ALTER TABLE project ADD COLUMN proof_opportunity_dismissed text CHECK (proof_opportunity_dismissed IS NULL OR proof_opportunity_dismissed ~ '^[a-f0-9]{64}$');
