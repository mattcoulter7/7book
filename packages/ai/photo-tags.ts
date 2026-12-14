export function photoTags(value: unknown) {
  if (!value || typeof value !== "object") return [];
  const { tags, sceneTags, objects } = value as Record<string, unknown>;
  const prior = Array.isArray(tags) ? [tags] : [sceneTags, objects];
  return [...new Set(prior.flatMap((set) => Array.isArray(set) ? set.filter((item): item is string => typeof item === "string") : [])
    .map((tag) => tag.trim().normalize("NFC").toLowerCase()).filter(Boolean))];
}
