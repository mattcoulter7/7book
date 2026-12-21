-- A failed photo handoff does not invalidate a separately confirmed place grant.
ALTER TABLE context_import_file ADD COLUMN photo_issue text;
