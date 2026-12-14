import { normalizeMetadata, type Place } from "./metadata";

export type Point = Place;
export type Capture = Point & { at: number; day: string };

export function interpret(raw: Record<string, unknown>, overrides: Record<string, unknown>) {
  const normalized = normalizeMetadata(raw, overrides);
  const { place: point, localDate: day, localDateTime: wall } = normalized;
  const reasons: string[] = [];
  if (!point && !normalized.googlePlaceId && !normalized.label && normalized.placeSource !== "Your correction") reasons.push("Missing location");
  if (normalized.placeConflict) reasons.push("Review conflicting locations");
  if (normalized.dateConflict) reasons.push("Review conflicting dates");
  const at = normalized.instant ? Date.parse(normalized.instant) : NaN;
  if (!Number.isFinite(at)) {
    if (!wall) reasons.push(day ? "Only the capture day is known" : normalized.dateRange ? "Only a date range is known" : "Missing capture time");
    else reasons.push("Could not determine the capture time from this photo");
  }
  return { reasons, at: Number.isFinite(at) ? at : null, point, capture: point && day && !reasons.length && Number.isFinite(at) ? { ...point, at, day } : null };
}

export function distanceKm(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * rad / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((a.longitude - b.longitude) * rad / 2) ** 2;
  return 12_742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function groupingFit(capture: Capture, first: Capture, closest: Capture) {
  const gap = Math.abs(capture.at - closest.at) / 60_000;
  const span = Math.abs(capture.at - first.at) / 60_000;
  const distance = distanceKm(capture, first);
  if (gap <= 90 && span <= 360 && distance <= (gap < 25 ? 4 : 2)) return "fit";
  if (gap <= 120 && span <= 390 && distance <= 5) return "uncertain";
  return "separate";
}

export type GroupCapture = { day: string; clock: number | null; place: Point | null; families: string[] };
const hour = 3_600_000;
const dayMillis = 24 * hour;
const midnight = (day: string) => Date.parse(day + "T00:00:00Z");

export function groupCapture(raw: Record<string, unknown>, overrides: Record<string, unknown>): GroupCapture {
  const metadata = normalizeMetadata(raw, overrides);
  return { day: metadata.localDate ?? "", clock: metadata.localDateTime ? Date.parse(metadata.localDateTime + "Z") : null,
    place: metadata.placeConflict ? null : metadata.place, families: metadata.variantKeys };
}

export function groupDistance(photo: GroupCapture, members: GroupCapture[], bookDays: number) {
  if (photo.families.some((id) => members.some((member) => member.families.includes(id)))) return -1;
  if (!photo.day) return members.every((member) => !member.day) ? 0 : null;
  const dated = members.filter((member) => member.day);
  if (!dated.length) return null;
  const [maxGap, maxSpan, maxKm] = bookDays <= 7 ? [2, 6, 4] : bookDays <= 35 ? [12, 32, 8] : [36, 72, 15];
  let nearest = Infinity;
  for (const member of dated) {
    if (bookDays <= 7 && photo.day !== member.day) return null;
    const dayGap = Math.abs(midnight(photo.day) - midnight(member.day));
    const gap = photo.clock !== null && member.clock !== null ? Math.abs(photo.clock - member.clock) : dayGap;
    if (gap > maxSpan * hour || (photo.place && member.place && distanceKm(photo.place, member.place) > maxKm)) return null;
    nearest = Math.min(nearest, gap);
  }
  const days = [photo, ...dated].map((item) => midnight(item.day));
  return Math.max(...days) - Math.min(...days) <= Math.ceil(maxSpan / 24) * dayMillis && nearest <= maxGap * hour ? nearest : null;
}
