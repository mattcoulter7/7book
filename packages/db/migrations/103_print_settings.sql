ALTER TABLE project ADD COLUMN page_layout text NOT NULL DEFAULT 'auto' CHECK (page_layout IN ('auto','single'));
ALTER TABLE project ADD COLUMN captions boolean NOT NULL DEFAULT true;
ALTER TABLE project ADD COLUMN cover_color text NOT NULL DEFAULT 'coral' CHECK (cover_color IN ('paper','plum','butter','coral'));
ALTER TABLE project ADD COLUMN paper_style text NOT NULL DEFAULT 'tinted' CHECK (paper_style IN ('warm','tinted'));

-- Existing drafts keep their current print appearance. New books use the warm paper style.
ALTER TABLE project ALTER COLUMN cover_color SET DEFAULT 'paper';
ALTER TABLE project ALTER COLUMN paper_style SET DEFAULT 'warm';
