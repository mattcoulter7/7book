ALTER TABLE project DROP CONSTRAINT project_print_size;
ALTER TABLE project ADD CONSTRAINT project_print_size CHECK (
  size IN ('legacy', '13x10', '14x14', '20x15', '21x21', '28x21', '21x28', '30x30', '39x29',
    '8x6', '11x8.5', '14x10.5', 'a4-portrait', 'a4-landscape', 'a5-portrait', 'a5-landscape')
);
