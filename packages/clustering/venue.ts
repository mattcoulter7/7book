import { distanceKm } from "./index";
import type { Place } from "./metadata";

export type Venue = { placeIdentity?: string | null; googlePlaceId?: string | null; label?: string | null; place?: Place | null };
export type VenueRelation = "same" | "different" | "uncertain";
export const venuePairKey = (left: string, right: string) => JSON.stringify(left < right ? [left, right] : [right, left]);
export const venueWords = (value: string) => value.normalize("NFKD").toLowerCase()
  .replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export const venueIdentity = (venue: Venue) => venue.placeIdentity ?? venue.googlePlaceId;

export function compareVenues(a: Venue, b: Venue, decisions?: ReadonlyMap<string, VenueRelation>): VenueRelation {
  const left = venueIdentity(a);
  const right = venueIdentity(b);
  if (left && right) {
    if (left === right) return "same";
    const decided = decisions?.get(venuePairKey(left, right));
    if (decided) return decided;
  }
  const x = venueWords(a.label ?? "");
  const y = venueWords(b.label ?? "");
  const gap = a.place && b.place ? distanceKm(a.place, b.place) : null;
  if (x && x === y && (gap !== null && gap <= .075 || gap === null && (!left || !right))) return "same";
  if ((!left || !right) && x && y && x !== y && gap !== null && gap > .25) return "different";
  return "uncertain";
}

type Details = { id: string; label: string; address: string; point: Place | null };
// Compare live details in the browser. The application saves the relationship,
// while the provider's address, label and pin stay in the current map session.
export function comparePlaceDetails(a: Details, b: Details): VenueRelation {
  if (a.id === b.id) return "same";
  const x = venueWords(a.label);
  const y = venueWords(b.label);
  const addressA = venueWords(a.address);
  const addressB = venueWords(b.address);
  if (!x || !y || !addressA || !addressB || !a.point || !b.point) return "uncertain";
  // An address or Plus Code can locate a photo without identifying the venue.
  const geographicLabel = ({ label, address }: Details) =>
    /^[23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{2,3}(?:\s|$)/iu.test(label.trim()) ||
    /^\d/u.test(label.trim()) && venueWords(label) === venueWords(address.split(",")[0]);
  if (geographicLabel(a) || geographicLabel(b)) return "uncertain";
  const gap = distanceKm(a.point, b.point);
  const unqualified = (details: Details) => {
    const [name, ...suffix] = details.label.split(",");
    return suffix.length && suffix.every((part) => venueWords(details.address).includes(venueWords(part)))
      ? venueWords(name) : venueWords(details.label);
  };
  const sameName = x === y || x.replaceAll(" ", "") === y.replaceAll(" ", "") || unqualified(a) === unqualified(b);
  if (sameName && addressA === addressB && gap <= .06) return "same";
  if (sameName && gap < 1) return "uncertain";
  const relatedNames = x.includes(y) || y.includes(x) || x.split(" ").some((term) => term.length > 3 && y.split(" ").includes(term));
  if (relatedNames && gap < .25) return "uncertain";
  if (gap > .18 && addressA !== addressB || !sameName && !relatedNames && addressA !== addressB && gap > .012) return "different";
  return "uncertain";
}
