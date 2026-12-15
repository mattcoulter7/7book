ALTER TABLE project ADD COLUMN pdf_limit_mb integer CHECK (pdf_limit_mb BETWEEN 1 AND 10000);
