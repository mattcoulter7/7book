import { normalizeMetadata, type Place } from "./metadata";

export type Point = Place;
export type Capture = Point & { at: number; day: string };

function utcFromWall(wall: string, zone: string) {
  const parsed = Date.parse(wall + "Z");
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 19) !== wall.slice(0, 19)) return [];
  const format = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "medium", hourCycle: "h23", timeZone: zone });
  const asWall = (instant: number) => format.format(instant).replace(" ", "T");
  const offsets = new Set([-36, 0, 36].map((hours) => {
    const instant = Math.trunc(parsed / 1000) * 1000 + hours * 3_600_000;
    return Date.parse(asWall(instant) + "Z") - instant;
  }));
  return Array.from(offsets, (offset) => parsed - offset).filter((instant) => asWall(instant) === wall.slice(0, 19));
}

export function interpret(raw: Record<string, unknown>, overrides: Record<string, unknown>, zone: string, confirmed: boolean) {
  const normalized = normalizeMetadata(raw, overrides);
  const { place: point, localDate: day, localDateTime: wall } = normalized;
  const reasons: string[] = [];
  if (!point) reasons.push("Missing location");
  if (normalized.placeConflict) reasons.push("Review conflicting locations");
  if (normalized.dateConflict) reasons.push("Review conflicting dates");
  let at = normalized.instant ? Date.parse(normalized.instant) : NaN;
  if (!Number.isFinite(at)) {
    if (!wall) reasons.push(day ? "Only the capture day is known" : normalized.dateRange ? "Only a date range is known" : "Missing capture time");
    else if (!confirmed) reasons.push("Confirm the camera timezone");
    else {
      try {
        const candidates = utcFromWall(wall, zone);
        if (candidates.length === 1) at = candidates[0];
        else reasons.push(candidates.length ? "Ambiguous camera time" : "Camera time does not exist in this timezone");
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        reasons.push("Choose a valid camera timezone");
      }
    }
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
