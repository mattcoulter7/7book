CREATE INDEX upload_session_project_state ON upload_session(project,state,created_at);
CREATE INDEX project_asset_gallery ON project_asset(project,imported_at DESC,asset DESC) WHERE included;
