import type { GalleryPhoto } from "@7book/domain/account-gallery";

export function galleryPhotoMatches(photo: GalleryPhoto, filter: string, day: string, membership: string, onPage = false) {
  return (!day || photo.day === day) && (!membership || photo.projects.includes(membership)) && (
    filter === "all" || filter === "unpicked" && !photo.keeper || filter === "review" && (photo.needsDate || photo.needsPlace || photo.conflict) ||
    filter === "missing-date" && photo.needsDate || filter === "missing-place" && (photo.state === "ready" && photo.needsPlace) ||
    filter === "on-page" && onPage || filter === "not-on-page" && !onPage || filter === "unplaced" && photo.state === "ready" && (photo.needsDate || photo.needsPlace) ||
    filter === "missing-coordinates" && (photo.missingCoordinates ?? photo.needsPlace) || filter === "assessed" && photo.score != null || filter === "unassessed" && photo.score == null ||
    filter === "picked" && photo.keeper || filter === "in-book" && photo.projects.length > 0 || filter === "outside-books" && photo.projects.length === 0 ||
    filter === "processing" && photo.steps.some((step) => ["running", "pending", "retrying", "blocked"].includes(step.state)) || (filter === "standouts" || filter === "unpicked-standouts" && !photo.keeper) && (photo.score ?? 0) >= 80);
}

export function compareGalleryPhotos(a: GalleryPhoto, b: GalleryPhoto, sort: string, chronological = false) {
  const tie = a.id.localeCompare(b.id);
  if (sort === "fewest-people") return (a.peopleCount ?? 501) - (b.peopleCount ?? 501) || tie;
  if (sort === "most-people") return (b.peopleCount ?? -1) - (a.peopleCount ?? -1) || tie;
  if (sort === "highest-score") return (b.score ?? -1) - (a.score ?? -1) || tie;
  if (sort === "lowest-score") return (a.score ?? 101) - (b.score ?? 101) || tie;
  if (sort === "earliest" || sort === "latest" || chronological && sort === "default") {
    if (!a.day || !b.day) return Number(!a.day) - Number(!b.day) || tie;
    const day = sort === "latest" ? b.day.localeCompare(a.day) : a.day.localeCompare(b.day);
    if (day) return day;
    if (!a.captureTime || !b.captureTime) return Number(!a.captureTime) - Number(!b.captureTime) || tie;
    return (sort === "latest" ? b.captureTime.localeCompare(a.captureTime) : a.captureTime.localeCompare(b.captureTime)) || tie;
  }
  if (sort === "recent") return (b.upload?.at ?? "").localeCompare(a.upload?.at ?? "") || tie;
  return 0;
}
