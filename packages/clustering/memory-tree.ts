import { distanceKm, type GroupCapture } from "./index";
import { similarity } from "../selection";

export type Grouping = "time" | "place" | "similarity" | "manual" | "uncertain" | "theme";
export type TripSource = "time" | "place";
export type MomentPhoto = GroupCapture & { id: string; vector: number[] | null; label: string | null; subjects?: string[] };
export type Moment = { photos: MomentPhoto[]; grouping: Grouping; theme?: string };
export type Trip<T extends Moment = Moment> = { moments: T[]; source: TripSource };

const hour = 3_600_000;
const day = 24 * hour;
const dayStamp = (capture: GroupCapture) => Date.parse(capture.day + "T00:00:00Z");
export const captureTime = (capture: GroupCapture) => capture.clock ?? dayStamp(capture);
const generic = new Set(["people", "person", "outdoors", "indoors", "group", "tree", "trees", "sky", "building", "water"]);
const broadThemes = new Set([...generic, "background", "close up", "closeup", "daytime", "night", "portrait", "selfie", "food", "drink", "dessert",
  "cup", "table", "plate", "street", "outdoor", "indoor", "travel", "holiday", "landscape", "photo", "light", "walking", "flowers", "wall", "path"]);

function sharedSubjects(photo: MomentPhoto, other: MomentPhoto) {
  const labels = new Set(other.subjects?.map((value) => value.trim().toLowerCase()));
  return new Set(photo.subjects?.map((value) => value.trim().toLowerCase())
    .filter((value) => value && !generic.has(value) && labels.has(value))).size;
}

export function momentFit(photo: MomentPhoto, photos: MomentPhoto[]) {
  if (photo.families.some((key) => photos.some((item) => item.families.includes(key)))) {
    return { distance: -1, grouping: "similarity" as const };
  }
  if (!photo.day || !photos.length || photos.some((item) => item.day !== photo.day)) return null;
  const nearest = photos.reduce((best, item) =>
    Math.abs(captureTime(item) - captureTime(photo)) < Math.abs(captureTime(best) - captureTime(photo)) ? item : best);
  const visual = photo.vector && nearest.vector ? similarity(photo.vector, nearest.vector) : null;
  const subjects = sharedSubjects(photo, nearest);
  const distance = photo.place && nearest.place ? distanceKm(photo.place, nearest.place) : null;
  const knownClock = photo.clock !== null && nearest.clock !== null;
  const gap = knownClock ? Math.abs(captureTime(photo) - captureTime(nearest)) : 0;
  const span = photo.clock === null ? 0 : Math.max(0, ...photos.flatMap((item) =>
    item.clock === null ? [] : [Math.abs(item.clock - photo.clock!)]));
  if (span > 3 * hour || (distance ?? 0) > 4) return null;
  if (visual !== null && visual >= .86 && (!knownClock || gap <= 100 * hour / 60)) {
    return { distance: gap / hour - visual, grouping: "similarity" as const };
  }
  if (subjects >= 2 && knownClock && gap <= 75 * hour / 60 && (distance ?? 0) <= 1.6 &&
    (visual !== null && visual >= .72 || distance !== null && distance <= .25)) {
    return { distance: gap / hour - .25, grouping: "similarity" as const };
  }
  if (knownClock && gap <= 55 * hour / 60 && (distance ?? 0) <= 1.6 && (visual === null || visual >= .60 || gap <= 12 * hour / 60)) {
    return { distance: gap / hour, grouping: distance === null ? "time" as const : "place" as const };
  }
  if (!knownClock && gap <= day && distance !== null && distance <= .25) {
    return { distance: .75, grouping: "place" as const };
  }
  return null;
}

export function tripFit<T extends Moment>(moment: T, trip: Trip<T>): TripSource | null {
  if (moment.grouping === "theme" || trip.moments.some((item) => item.grouping === "theme")) return null;
  const dated = moment.photos.filter((item) => item.day);
  const members = trip.moments.flatMap((item) => item.photos).filter((item) => item.day);
  if (!dated.length || !members.length) return null;
  const days = [...dated, ...members].map(dayStamp);
  if (Math.max(...days) - Math.min(...days) > 3 * day) return null;
  let closest = Infinity;
  let geographic = false;
  for (const photo of dated) for (const member of members) {
    if (photo.place && member.place) {
      if (distanceKm(photo.place, member.place) > 80) return null;
      geographic = true;
    }
    const gap = photo.clock !== null && member.clock !== null ? Math.abs(captureTime(photo) - captureTime(member))
      : Math.abs(dayStamp(photo) - dayStamp(member));
    closest = Math.min(closest, gap);
  }
  // Geographic evidence lets an overnight trip span several nearby stops.
  if (geographic) return closest <= 38 * hour ? "place" : null;
  return closest <= 26 * hour ? "time" : null;
}

export function splitMoments(photos: MomentPhoto[]) {
  const moments: Moment[] = [];
  const review: MomentPhoto[] = [];
  const byFamily = new Map<string, Moment>();
  const byDay = new Map<string, Moment[]>();
  const daysToReview = new Map<string, Moment>();
  const ordered = [...photos].sort((a, b) =>
    (captureTime(a) || Infinity) - (captureTime(b) || Infinity) || a.id.localeCompare(b.id));
  for (const photo of ordered) {
    const family = photo.families.map((key) => byFamily.get(key)).find(Boolean);
    const neighbors = byDay.get(photo.day) ?? [];
    const matches = neighbors.flatMap((moment) => {
      const fit = momentFit(photo, moment.photos);
      return fit ? [{ moment, ...fit }] : [];
    }).sort((a, b) => a.distance - b.distance);
    const chosen = family ?? matches[0]?.moment ?? (photo.clock === null ? daysToReview.get(photo.day) : undefined);
    if (chosen) {
      chosen.photos.push(photo);
      if (chosen.grouping !== "uncertain" && (family || matches[0]?.grouping === "similarity")) chosen.grouping = "similarity";
      for (const key of photo.families) byFamily.set(key, chosen);
    } else if (!photo.day) {
      review.push(photo);
    } else {
      const moment: Moment = { photos: [photo], grouping: photo.clock === null ? "uncertain" : photo.place ? "place" : "time" };
      moments.push(moment);
      neighbors.push(moment);
      byDay.set(photo.day, neighbors);
      if (photo.clock === null) daysToReview.set(photo.day, moment);
      for (const key of photo.families) byFamily.set(key, moment);
    }
  }
  return { moments, review };
}

export function combineTagOutliers(moments: Moment[]) {
  const byTag = new Map<string, MomentPhoto[]>();
  for (const moment of moments) {
    const [photo] = moment.photos;
    if (moment.photos.length !== 1 || !photo?.day || moment.grouping === "manual") continue;
    const tags = new Set(photo.subjects?.map((tag) => tag.trim().normalize("NFC").toLowerCase().replace(/[-\s]+/gu, " ")));
    for (const tag of tags) {
      if (tag.length < 2 || tag.length > 40 || broadThemes.has(tag) || !/^[\p{L}\p{N}][\p{L}\p{N} '&’]+$/u.test(tag)) continue;
      const matches = byTag.get(tag) ?? [];
      matches.push(photo);
      byTag.set(tag, matches);
    }
  }
  const dates = (photos: MomentPhoto[]) => new Set(photos.map((photo) => photo.day)).size;
  const themes = [...byTag].map(([tag, photos]) => ({ tag, photos, days: dates(photos) }))
    .filter((theme) => theme.days >= 3)
    .sort((a, b) => b.days - a.days || b.photos.length - a.photos.length || b.tag.length - a.tag.length || a.tag.localeCompare(b.tag));
  const assigned = new Set<string>();
  const grouped: Moment[] = [];
  for (const { tag, photos } of themes) {
    const eligible = photos.filter(({ id }) => !assigned.has(id));
    if (dates(eligible) < 3) continue;
    for (const photo of eligible) assigned.add(photo.id);
    grouped.push({ photos: eligible, grouping: "theme", theme: tag });
  }
  return [...moments.filter((moment) => moment.photos.length !== 1 || !assigned.has(moment.photos[0].id)), ...grouped];
}

export function collectTrips<T extends Moment>(moments: T[]) {
  const trips: Trip<T>[] = [];
  let previous: Trip<T> | undefined;
  for (const moment of moments) {
    if (moment.grouping === "theme") {
      trips.push({ moments: [moment], source: "time" });
      continue;
    }
    const fit = previous && tripFit(moment, previous);
    if (previous && fit) {
      previous.moments.push(moment);
      if (fit === "place") previous.source = fit;
    } else {
      previous = { moments: [moment], source: moment.photos.some((photo) => photo.place) ? "place" : "time" };
      trips.push(previous);
    }
  }
  return trips;
}
