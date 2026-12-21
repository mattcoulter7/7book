import lookupTimezone from "@photostructure/tz-lookup";

export type Place = { latitude: number; longitude: number };
export type RawMetadata = Record<string, unknown>;
type DateCandidate = { source: string; day: string; wall: string | null; instant: string | null; offset: string | null; zone?: string };
type PlaceCandidate = Place & { source: string; provenance?: "camera" | "takeout-exif" | "takeout-location" };

export function point(latitude: unknown, longitude: unknown, explicit = false): Place | null {
  if (typeof latitude !== "number" || typeof longitude !== "number" || !Number.isFinite(latitude) || !Number.isFinite(longitude)
    || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || (!explicit && latitude === 0 && longitude === 0)) return null;
  return { latitude, longitude };
}
export function parseCapture(value: unknown, source: string, offset?: unknown, subsecond?: unknown): DateCandidate | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/^(\d{4}):(\d\d):(\d\d)/u, "$1-$2-$3").replace(" ", "T");
  const match = /^(\d{4}-\d\d-\d\d)(?:T(\d\d:\d\d:\d\d)(\.\d+)?(Z|[+-]\d\d:?\d\d)?)?$/iu.exec(normalized);
  if (!match) return null;
  const [, day, clock, fraction, zone] = match;
  if (day < "1839-01-01" || day === "1904-01-01" || day > "2199-12-31") return null;
  const dayCheck = new Date(day + "T00:00:00Z");
  if (!Number.isFinite(+dayCheck) || dayCheck.toISOString().slice(0, 10) !== day) return null;
  if (!clock) return { source, day, wall: null, instant: null, offset: null };
  const extra = typeof subsecond === "string" && /^\d{1,9}$/u.test(subsecond) ? "." + subsecond : "";
  const wall = day + "T" + clock + (fraction ?? extra);
  const check = new Date(wall + "Z");
  if (!Number.isFinite(+check) || check.toISOString().slice(0, 19) !== wall.slice(0, 19)) return null;
  const valueOffset = (zone ?? (typeof offset === "string" ? offset : "")).trim().toUpperCase().replace(/^([+-]\d\d)(\d\d)$/u, "$1:$2");
  const offsetMatch = /^[+-](\d\d):(\d\d)$/u.exec(valueOffset);
  const validOffset = valueOffset === "Z" || Boolean(offsetMatch && (+offsetMatch[1] < 14 && +offsetMatch[2] < 60 || offsetMatch[1] === "14" && offsetMatch[2] === "00"));
  if (!validOffset) return { source, day, wall, instant: null, offset: null };
  const timestamp = new Date(wall + valueOffset);
  return Number.isFinite(+timestamp) ? { source, day, wall, instant: timestamp.toISOString(), offset: valueOffset } : null;
}

function record(value: unknown): RawMetadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RawMetadata : {};
}

export function googlePhotoUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 512) return null;
  try {
    const url = new URL(value);
    if (url.origin === "https://photos.google.com" && !url.username && !url.password && /^\/photo\/[\w-]+$/u.test(url.pathname)) return url.origin + url.pathname;
  } catch {}
  return null;
}

const wallFormats = new Map<string, Intl.DateTimeFormat>();
function wallAt(at: number, zone: string) {
  let format = wallFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "medium", hourCycle: "h23", timeZone: zone });
    wallFormats.set(zone, format);
  }
  return format.format(at).replace(" ", "T");
}

export function captureInstantInZone(wall: string, zone: string, gpsTime = NaN) {
  const stamp = Date.parse(wall + "Z");
  if (!Number.isFinite(stamp)) return null;
  const offsets = new Set([-36, 0, 36].map((hours) => {
    const at = Math.trunc(stamp / 1000) * 1000 + hours * 3_600_000;
    return Date.parse(wallAt(at, zone) + "Z") - at;
  }));
  const possible = [...offsets].map((offset) => stamp - offset).filter((at) => wallAt(at, zone) === wall.slice(0, 19));
  const matched = possible.filter((at) => Math.abs(at - gpsTime) < 15 * 60_000);
  const at = matched.length === 1 ? matched[0] : possible.length === 1 ? possible[0] : undefined;
  return at === undefined ? null : { zone, instant: new Date(at).toISOString() };
}

function inferInstant(wall: string, place: Place, gps: DateCandidate | null) {
  return captureInstantInZone(wall, lookupTimezone(place.latitude, place.longitude), gps?.instant ? Date.parse(gps.instant) : NaN);
}

function localizeTakeoutTime(time: DateCandidate, zone: string): DateCandidate {
  const at = Date.parse(time.instant!);
  const wall = wallAt(at, zone);
  const minutes = Math.round((Date.parse(wall + "Z") - at) / 60_000);
  const hours = String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0");
  const remainder = String(Math.abs(minutes) % 60).padStart(2, "0");
  return { ...time, day: wall.slice(0, 10), wall, offset: (minutes < 0 ? "-" : "+") + hours + ":" + remainder, zone };
}

export function normalizeMetadata(raw: RawMetadata, overrides: RawMetadata = {}) {
  const corrections = { ...record(raw["7book:Corrections"]), ...overrides };
  const savedPlace = record(corrections.placeDetails);
  const sourceList = Object.values(record(raw["7book:Sidecars"])).map(record);
  const google = sourceList.filter((data) => data.source === "Google Photos");
  const people = new Map<string, string>();
  for (const data of google) for (const name of Array.isArray(data.people) ? data.people : []) {
    if (typeof name === "string" && name.trim()) people.set(name.trim().normalize("NFC").toLowerCase(), name.trim().normalize("NFC"));
  }
  const urls = google.map((data) => googlePhotoUrl(data.url)).filter((url): url is string => Boolean(url));
  const variantKeys = [...new Set([...urls, ...google.flatMap((data) => typeof data.variantKey === "string" ? [data.variantKey] : [])])];
  const placeSources: PlaceCandidate[] = [];
  const addPlace = (value: Place | null, source: string, provenance?: PlaceCandidate["provenance"]) => {
    if (value && !placeSources.some((other) => (provenance || other.source === source) && other.latitude === value.latitude && other.longitude === value.longitude)) {
      placeSources.push({ ...value, source, ...(provenance ? { provenance } : {}) });
    }
  };
  addPlace(point(raw["Composite:GPSLatitude"], raw["Composite:GPSLongitude"]), "Camera GPS", "camera");
  for (const source of sourceList) {
    if (source.source === "Google Photos" && (source.geoDataExif || source.geoData)) {
      const original = record(source.geoDataExif), location = record(source.geoData);
      addPlace(point(original.latitude, original.longitude), "Google Photos", "takeout-exif");
      addPlace(point(location.latitude, location.longitude), "Google Photos", "takeout-location");
    } else addPlace(point(source.latitude, source.longitude), String(source.source));
  }
  const chosenPlace = "latitude" in corrections || "longitude" in corrections
    ? point(corrections.latitude, corrections.longitude, true) : placeSources[0] ?? null;
  // The primary coordinate from each legacy sidecar remains its original
  // EXIF field when present. Keep separately supplied edited pins visible as
  // observations without turning a weaker alternative into a new GPS veto.
  const primaryPlaces = [
    point(raw["Composite:GPSLatitude"], raw["Composite:GPSLongitude"]),
    ...sourceList.map((source) => {
      if (source.source === "Google Photos" && (source.geoDataExif || source.geoData)) {
        const original = record(source.geoDataExif), location = record(source.geoData);
        return point(original.latitude, original.longitude) ?? point(location.latitude, location.longitude);
      }
      return point(source.latitude, source.longitude);
    }),
  ].filter((candidate): candidate is Place => Boolean(candidate));
  const placeConflict = !("latitude" in corrections) && Boolean(chosenPlace && primaryPlaces.some((candidate) =>
    Math.abs(candidate.latitude - chosenPlace.latitude) > .025 || Math.abs(candidate.longitude - chosenPlace.longitude) > .025));
  const sidecarTimes = new Map<string, DateCandidate>();
  for (const data of sourceList) {
    const time = parseCapture(data.capture, String(data.source));
    if (!time) continue;
    const localized = time.source === "Google Photos" && time.instant && chosenPlace && !placeConflict
      ? localizeTakeoutTime(time, lookupTimezone(chosenPlace.latitude, chosenPlace.longitude)) : time;
    sidecarTimes.set(JSON.stringify(localized), localized);
  }
  const times = [
    parseCapture(raw["ExifIFD:DateTimeOriginal"], "EXIF capture", raw["ExifIFD:OffsetTimeOriginal"], String(raw["ExifIFD:SubSecTimeOriginal"] ?? "")),
    parseCapture(raw["XMP-exif:DateTimeOriginal"], "XMP capture"),
    parseCapture(raw["Keys:CreationDate"], "QuickTime creation date"),
    ...sidecarTimes.values(),
    parseCapture(raw["XMP-photoshop:DateCreated"], "XMP date created"),
    parseCapture(raw["ExifIFD:CreateDate"], "EXIF digitized", raw["ExifIFD:OffsetTimeDigitized"]),
    parseCapture(raw["XMP-xmp:CreateDate"], "XMP creation"),
    parseCapture(typeof raw["IPTC:DateCreated"] === "string" && typeof raw["IPTC:TimeCreated"] === "string"
      ? raw["IPTC:DateCreated"] + " " + raw["IPTC:TimeCreated"] : raw["IPTC:DateCreated"], "IPTC date created"),
    parseCapture(raw["Composite:GPSDateTime"], "GPS time", "Z"),
    parseCapture(raw["QuickTime:CreateDate"], "QuickTime creation"),
    parseCapture(raw["PNG:CreationTime"], "PNG creation"),
  ].filter((date): date is DateCandidate => date !== null);
  const manualDate = corrections.capture == null && corrections.day == null ? null
    : parseCapture(corrections.capture ?? corrections.day, "Your correction");
  const interval = record(corrections.dateRange);
  const start = parseCapture(interval.start, "Your correction");
  const end = parseCapture(interval.end, "Your correction");
  const dateRange = !manualDate && start && end && !start.wall && !end.wall && start.day <= end.day
    ? { start: start.day, end: end.day } : null;
  const observed = times.find((item) => item.wall) ?? times[0];
  const outsideRange = Boolean(dateRange && observed && (observed.day < dateRange.start || observed.day > dateRange.end));
  const chosenDate = manualDate ?? (outsideRange ? null : observed);
  const gps = parseCapture(raw["Composite:GPSDateTime"], "GPS time", "Z");
  const matching = chosenDate?.wall && !chosenDate.instant && !manualDate
    ? times.find((candidate) => candidate.source !== "GPS time" && candidate.instant &&
      candidate.wall?.slice(0, 19) === chosenDate.wall!.slice(0, 19)) : undefined;
  const inferred = chosenDate?.wall && !chosenDate.instant && !matching && chosenPlace && !placeConflict
    ? inferInstant(chosenDate.wall, chosenPlace, gps) : null;
  const instant = chosenDate?.instant ?? matching?.instant ?? inferred?.instant ?? null;
  const dateConflict = outsideRange || !manualDate && Boolean(chosenDate && times.some((candidate) => candidate.day !== chosenDate.day &&
      (candidate.instant && instant ? Math.abs(Date.parse(candidate.instant) - Date.parse(instant)) > 15 * 60_000 : true)));
  return {
    people: [...people.values()].sort((a, b) => a.localeCompare(b)), sourceUrl: urls[0] ?? null, variantKeys,
    instant, inferredZone: chosenDate?.zone ?? matching?.zone ?? inferred?.zone ?? null, localDateTime: chosenDate?.wall ?? null, localDate: chosenDate?.day ?? null,
    precision: instant ? "instant" : chosenDate?.wall ? "local_datetime" : chosenDate ? "day" : "unknown",
    offset: chosenDate?.offset ?? matching?.offset ?? null, dateSource: chosenDate?.source ?? (dateRange ? "Your correction" : null), dateRange, dateConflict, placeConflict, place: chosenPlace,
    placeSource: "latitude" in corrections ? "Your correction" : placeSources[0]?.source ?? null,
    label: typeof corrections.placeLabel === "string" ? corrections.placeLabel : null,
    venuePoint: point(savedPlace.latitude, savedPlace.longitude, true),
    placeRegions: Array.isArray(savedPlace.regions) ? savedPlace.regions.filter((item): item is string => typeof item === "string") : [],
    automaticPlaceSource: typeof corrections.automaticPlaceSource === "string" ? corrections.automaticPlaceSource : null,
    placeIdentity: typeof corrections.placeIdentity === "string" ? corrections.placeIdentity : null,
    googlePlaceId: typeof corrections.googlePlaceId === "string" ? corrections.googlePlaceId : null,
    placeEvidence: corrections.placeEvidence === "reference" || corrections.placeEvidence === "confirmed" ? corrections.placeEvidence : null,
    times, places: placeSources,
  };
}
