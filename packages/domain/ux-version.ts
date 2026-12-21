/** Deployment-scoped v2.2 selection. A shared book follows its owner's cohort. */
export function v22UxEnabled(owner: string, mode = process.env.SEVEN_V22_UX, owners = process.env.SEVEN_V22_UX_OWNERS) {
  if (mode === "0") return false;
  if (mode !== "cohort") return true;
  return (owners ?? "").split(",").some((candidate) => candidate.trim() === owner);
}

/** Independently reversible interface update. Book membership and consent are unaffected. */
export function v23UxEnabled(mode = process.env.SEVEN_V23_UX) { return mode !== "0"; }
