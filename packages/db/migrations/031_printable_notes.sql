-- Notes written when the interface described them as private require an explicit save
-- or inclusion before they can appear in a shared book or export.
ALTER TABLE asset ADD COLUMN note_printable boolean NOT NULL DEFAULT false;
ALTER TABLE memory ADD COLUMN note_printable boolean NOT NULL DEFAULT false;
