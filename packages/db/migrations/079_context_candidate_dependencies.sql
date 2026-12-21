-- Keep the reverse references for unresolved candidates as well as placements.
-- Removed observations and deleted drafts cannot leave dangling evidence.
CREATE TABLE context_candidate_dependency (
  window_id uuid NOT NULL REFERENCES place_resolution_window(id) ON DELETE CASCADE,
  asset uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  observation uuid NOT NULL REFERENCES context_observation(id) ON DELETE CASCADE,
  PRIMARY KEY (window_id,asset,observation)
);
CREATE INDEX context_candidate_dependency_reverse ON context_candidate_dependency(observation,window_id);
