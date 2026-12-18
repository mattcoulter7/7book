CREATE INDEX asset_assessment_approval_batch ON asset(assessment_approval) WHERE assessment_approval IS NOT NULL;
CREATE INDEX photo_assessment_usage_approval ON photo_assessment_usage(approval) WHERE approval IS NOT NULL;
