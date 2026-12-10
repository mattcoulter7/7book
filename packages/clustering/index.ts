import { normalizeMetadata, type Place } from "./metadata";

export type Point = Place;
export type Capture = Point & { at: number; day: string };

export function interpret(raw: Record<string, unknown>, overrides: Record<string, unknown>) {
  const normalized = normalizeMetadata(raw, overrides);
  const { place: point, localDate: day, localDateTime: wall } = normalized;
  const reasons: string[] = [];
  if (!point) reasons.push("Missing location");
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
