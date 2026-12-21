-- Untimed imported labels can contain shorter text observed in a photograph.
-- Index the necessary four-character prefix before the exact substring test.
CREATE INDEX asset_analysis_context_venue_prefix
  ON asset_analysis(left(lower(result->>'venueText'),4),asset)
  WHERE length(result->>'venueText')>=4;
