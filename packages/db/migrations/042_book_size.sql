UPDATE project SET size = 'legacy' WHERE size = '10x8';

ALTER TABLE project ALTER COLUMN size SET DEFAULT '28x21';
ALTER TABLE project ADD CONSTRAINT project_print_size CHECK (
  size IN ('legacy', '13x10', '14x14', '20x15', '21x21', '28x21', '21x28', '30x30', '39x29')
);
