ALTER TABLE asset ADD COLUMN awaiting_assessment_approval boolean NOT NULL DEFAULT false;
CREATE INDEX asset_assessment_reapproval ON asset(assessment_approval) WHERE awaiting_assessment_approval;
