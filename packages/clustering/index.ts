export type Point = { latitude: number; longitude: number };
export type Capture = Point & { at: number; day: string };

function coordinates(lat: unknown, lon: unknown): Point | null {
  if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)
    || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
  return { latitude: lat, longitude: lon };
}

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
  const reasons: string[] = [];
  const point = coordinates(
    "latitude" in overrides ? overrides.latitude : raw["Composite:GPSLatitude"],
    "longitude" in overrides ? overrides.longitude : raw["Composite:GPSLongitude"],
  );
  if (!point) reasons.push("Missing location");
  const exif = raw["ExifIFD:DateTimeOriginal"] ?? raw["XMP-exif:DateTimeOriginal"];
  const initial = typeof exif === "string" ? exif.replace(/^(\d{4}):(\d{2}):(\d{2}) /, "$1-$2-$3T") : "";
  const override = "capture" in overrides ? overrides.capture : undefined;
  const date = typeof override === "string" ? override : override === null ? "" : initial;
  const day = date.slice(0, 10);
  const offset = raw["ExifIFD:OffsetTimeOriginal"];
  const wall = date.match(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?/)?.[0];
  let at = NaN;
  if (!wall || !Number.isFinite(Date.parse(wall + "Z")) || new Date(Date.parse(wall + "Z")).toISOString().slice(0, 19) !== wall.slice(0, 19)) reasons.push("Missing capture time");
  else if (/(?:Z|[+-]\d\d:\d\d)$/.test(date)) at = Date.parse(date);
  else if (typeof offset === "string" && /^[+-]\d\d:\d\d$/.test(offset)) at = Date.parse(wall + offset);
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
  if (!Number.isFinite(at) && !reasons.some((reason) => /time/i.test(reason))) reasons.push("Missing capture time");
  return { reasons, at: Number.isFinite(at) ? at : null, point, capture: point && Number.isFinite(at) ? { ...point, at, day } : null };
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
