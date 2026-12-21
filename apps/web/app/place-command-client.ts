/** Translate the existing picker and date controls to the shared scoped placement command. */
export function photoPlacementInput(fields: Record<string, unknown>, selection: Record<string, unknown>) {
  let input: Record<string, unknown>;
  if (typeof fields.capture === "string" || typeof fields.day === "string") {
    input = { ...selection, op: "correctCapture", day: fields.day ?? String(fields.capture).slice(0, 10), capture: fields.capture };
  } else if (typeof fields.canonicalPlaceId === "string") {
    input = { ...selection, op: "setPlace", place: fields.canonicalPlaceId };
  } else if (fields.placeLabel || fields.googlePlaceId) {
    input = { ...selection, op: "namePlace", place: { label: fields.placeLabel || null, googlePlaceId: fields.googlePlaceId ?? undefined,
      point: typeof fields.latitude === "number" && typeof fields.longitude === "number"
        ? { latitude: fields.latitude, longitude: fields.longitude } : null } };
  } else if (fields.latitude != null || fields.longitude != null) {
    throw new Error("Give this place a name to use it in a memory.");
  } else {
    input = { ...selection, op: "clearPlace" };
  }
  return input;
}

export async function savePhotoPlacement(project: string | undefined, assets: string[], fields: Record<string, unknown>,
  versions?: Record<string, string | null>, revision?: number | null) {
  const input = photoPlacementInput(fields, { assets, versions, revision: revision ?? undefined, request: crypto.randomUUID() });
  const response = await fetch(project ? `/api/projects/${project}/workspace` : "/api/library", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(project ? { type: "placement", input } : input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message ?? "Could not save the photo details.");
  return result;
}
