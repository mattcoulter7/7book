ALTER TABLE project_asset ADD COLUMN board_position integer CHECK (board_position > 0);
