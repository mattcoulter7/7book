import { importLibrary, setOptions } from "@googlemaps/js-api-loader";
import { distanceKm } from "@7book/clustering";
import type { SearchBoundary } from "@7book/contracts/photo-search";
import { isAddressLabel } from "@7book/contracts/place-label";

export type Point = { latitude: number; longitude: number };
type MapPhoto = Point & { id: string; label: string };
export type GooglePlace = {
  id?: string;
  name: string; address: string | null; location: google.maps.LatLng | google.maps.LatLngLiteral; viewport: google.maps.LatLngBounds | google.maps.LatLngBoundsLiteral | null;
  attributions: google.maps.places.Attribution[];
  source?: "geoapify" | "personal"; distanceMeters?: number; boundary?: SearchBoundary;
  regions?: string[];
};
const coordinate = (value: Point): google.maps.LatLngLiteral => ({ lat: value.latitude, lng: value.longitude });
export const placePoint = (value: GooglePlace["location"]): Point => ({
  latitude: typeof value.lat === "function" ? value.lat() : value.lat,
  longitude: typeof value.lng === "function" ? value.lng() : value.lng,
});
const point = placePoint;
const listeners = new Set<() => void>();
let setup = false;
let rejected = false;

function configure(key: string) {
  if (rejected) throw new Error("Google map unavailable");
  if (!setup) {
    setup = true;
    const browser = window as Window & { gm_authFailure?: () => void };
    const previous = browser.gm_authFailure;
    browser.gm_authFailure = () => {
      rejected = true;
      for (const unavailable of listeners) unavailable();
      previous?.();
    };
    setOptions({ key, v: "quarterly", authReferrerPolicy: "origin" });
  }
}

type MapConfig = { googleMapsBrowserKey?: string | null; placeProvider?: "geoapify" | "google" };
let mapConfig: Promise<MapConfig> | undefined;
export function mapConfiguration() {
  return mapConfig ??= fetch("/api/map?config=1").then(async (response) => {
    if (!response.ok) throw new Error("Map unavailable");
    return await response.json() as MapConfig;
  }).catch((error) => { mapConfig = undefined; throw error; });
}

export async function googleMapsKey() {
  const config = await mapConfiguration();
  return config.placeProvider === "geoapify" ? null : config.googleMapsBrowserKey ?? null;
}

type IndependentPlace = Point & { placeLabel: string; detail?: string; specific?: boolean; boundary?: SearchBoundary; source?: "geoapify" | "personal"; distanceMeters?: number; regions?: string[] };

async function serverPlaces(params: URLSearchParams, signal?: AbortSignal): Promise<IndependentPlace[]> {
  const response = await fetch("/api/map?" + params, { signal, cache: "no-store" });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.message || "Place lookup is temporarily unavailable.");
  return response.json();
}

export type PlaceOption = { id: string; label: string; address: string; point: Point; cameraDistanceMeters?: number; source?: "geoapify" | "personal"; distanceMeters?: number };
const pendingLookups = new Map<string, Promise<PlaceOption[]>>();
const genericPlaceTypes = new Set(["street_address", "route", "premise", "subpremise", "plus_code", "intersection", "locality",
  "political", "postal_code", "neighborhood", "country", "geocode"]);
const namedPlaceTypes = new Set(["establishment", "point_of_interest", "landmark", "natural_feature", "tourist_attraction",
  "beach", "island", "lake", "mountain_peak", "nature_preserve", "river", "scenic_spot", "woods", "hiking_area", "park", "national_park"]);

function rankWiderPlaces(places: PlaceOption[], camera: Point) {
  const name = (label: string) => label.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
  const matches = places.map((place) => ({ ...place, cameraDistanceMeters: distanceKm(camera, place.point) * 1000 }));
  const distances = new Map(matches.map((place) => [name(place.label), place.cameraDistanceMeters] as const));
  function rank(place: typeof matches[number]) {
    const label = name(place.label);
    const destination = label.replace(/[\s,–—-]+(?:trail[\s-]*head|trail entrance|car[\s-]*park|parking(?: lot)?)$/u, "");
    // Keep access points available after their named destination when both are nearby.
    const destinationDistance = destination !== label ? distances.get(destination) : undefined;
    return destinationDistance === undefined ? place.cameraDistanceMeters : Math.max(place.cameraDistanceMeters, destinationDistance + 1);
  }
  return matches.toSorted((a, b) => rank(a) - rank(b));
}

async function reversePlaces(position: Point): Promise<PlaceOption[]> {
  const { Geocoder } = await importLibrary("geocoding");
  const { results } = await new Geocoder().geocode({ location: coordinate(position), fulfillOnZeroResults: true });
  return results.slice(0, 1).flatMap((result) => result.formatted_address ? [{
    id: result.place_id, label: result.formatted_address, address: "", point: position,
  }] : []);
}

export function googlePlaceOptions(key: string, { text, near, atPin }: { text?: string; near?: Point; atPin?: boolean }) {
  configure(key);
  const lookup = JSON.stringify([text, near, atPin]);
  const current = pendingLookups.get(lookup);
  if (current) return current;
  const value = (async () => {
    const fields = ["id", "displayName", "formattedAddress", "location", "types", "primaryType"];
    const option = (place: google.maps.places.Place): PlaceOption[] => {
      if (!place.id || !place.displayName || !place.location || isAddressLabel(place.displayName, place.formattedAddress)
        || place.primaryType && genericPlaceTypes.has(place.primaryType)
        || !place.types?.some((type) => namedPlaceTypes.has(type))) return [];
      return [{ id: place.id, label: place.displayName, address: place.formattedAddress ?? "", point: point(place.location) }];
    };
    if (text) {
      const { Place } = await importLibrary("places");
      const { places } = await Place.searchByText({ textQuery: text, maxResultCount: 6, fields,
        locationBias: near ? { center: coordinate(near), radius: atPin ? 1_000 : 25_000 } : undefined });
      const matches = places.flatMap(option);
      if (matches.length || !atPin) return matches;
    }
    if (!near) return [];
    if (!atPin) return reversePlaces(near);
    const { Place, SearchNearbyRankPreference } = await importLibrary("places");
    const center = coordinate(near);
    async function nearby(radius: number) {
      const { places } = await Place.searchNearby({ fields,
        locationRestriction: { center, radius }, rankPreference: SearchNearbyRankPreference.DISTANCE,
        maxResultCount: 8 });
      return places.flatMap(option);
    }
    const close = await nearby(35);
    return close.length ? close : rankWiderPlaces(await nearby(250), near);
  })().finally(() => pendingLookups.delete(lookup));
  pendingLookups.set(lookup, value);
  return value;
}

export async function googlePlaceLabel(key: string, position?: Point, placeId?: string) {
  if (placeId) return (await googleVenue(key, placeId)).label;
  if (!position) return "";
  return (await googlePlaceOptions(key, { near: position }))[0]?.label ?? "";
}

async function readVenue(key: string, placeId: string) {
  configure(key);
  const { Place } = await importLibrary("places");
  const { place } = await new Place({ id: placeId }).fetchFields({ fields: ["id", "displayName", "formattedAddress", "location"] });
  return { id: place.id || placeId, label: place.displayName || place.formattedAddress || "", address: place.formattedAddress || "",
    point: place.location ? point(place.location) : null };
}

const pendingVenues = new globalThis.Map<string, ReturnType<typeof readVenue>>();
export async function googleVenue(key: string, placeId: string) {
  if ((await mapConfiguration()).placeProvider === "geoapify") throw new Error("This saved place needs a new lookup.");
  const current = pendingVenues.get(placeId);
  if (current) return current;
  const value = readVenue(key, placeId).finally(() => pendingVenues.delete(placeId));
  pendingVenues.set(placeId, value);
  return value;
}

export async function searchWorldwidePlaces(key: string | null, text: string, near?: Point, signal?: AbortSignal) {
  const config = await mapConfiguration();
  if (config.placeProvider === "geoapify") {
    const params = new URLSearchParams({ q: text, autocomplete: "1", area: "1" });
    if (near) { params.set("lat", String(near.latitude)); params.set("lon", String(near.longitude)); }
    return (await serverPlaces(params, signal)).map((entry): GooglePlace => {
      const bounds = entry.boundary?.bounds;
      return { name: entry.placeLabel, address: entry.detail ?? null, location: coordinate(entry), source: entry.source, distanceMeters: entry.distanceMeters, regions: entry.regions,
        viewport: bounds ? { south: bounds[0], north: bounds[1], west: bounds[2], east: bounds[3] } : null, boundary: entry.boundary, attributions: [] };
    });
  }
  const googleKey = key ?? config.googleMapsBrowserKey;
  if (!googleKey) return [];
  configure(googleKey);
  return findPlaces(text, near);
}

export async function photoPlaceOptions(lookup: { text?: string; near?: Point; atPin?: boolean }): Promise<PlaceOption[]> {
  const config = await mapConfiguration();
  if (config.placeProvider !== "geoapify") return config.googleMapsBrowserKey ? googlePlaceOptions(config.googleMapsBrowserKey, lookup) : [];
  const params = new URLSearchParams();
  if (lookup.near) { params.set("lat", String(lookup.near.latitude)); params.set("lon", String(lookup.near.longitude)); }
  if (lookup.text) params.set("q", lookup.text);
  else if (lookup.near) params.set("nearby", "1");
  else return [];
  const found = await serverPlaces(params);
  return found.map((entry) => ({ id: `${entry.source ?? "geoapify"}:${entry.latitude}:${entry.longitude}:${entry.placeLabel}`,
    label: entry.placeLabel, address: entry.detail ?? "", point: entry, source: entry.source ?? "geoapify",
    cameraDistanceMeters: entry.distanceMeters ?? (lookup.near ? distanceKm(lookup.near, entry) * 1000 : undefined) }));
}

async function findPlaces(text: string, near?: Point): Promise<GooglePlace[]> {
  const { Place } = await importLibrary("places");
  const { places } = await Place.searchByText({ textQuery: text, maxResultCount: 6,
    fields: ["id", "displayName", "formattedAddress", "location", "viewport", "attributions"],
    locationBias: near ? { center: coordinate(near), radius: 10_000 } : { north: 85, south: -85, west: -180, east: 180 } });
  return places.flatMap((place) => place.displayName && place.location ? [{ id: place.id, name: place.displayName,
    address: place.formattedAddress ?? null, location: place.location, viewport: place.viewport ?? null, attributions: place.attributions ?? [] }] : []);
}

export async function googlePhotoPoints(key: string, venues: { id: string; placeId: string; label: string }[], signal: AbortSignal) {
  const groups = [...globalThis.Map.groupBy(venues, ({ placeId }) => placeId)];
  let next = 0;
  const points: (Point & { id: string; label: string })[] = [];
  let stop: () => void;
  const timeout = new Promise<void>((resolve) => { stop = resolve; });
  signal.addEventListener("abort", stop!, { once: true });
  const workers = Array.from({ length: Math.min(groups.length, 6) }, async () => {
    while (next < groups.length && !signal.aborted) {
      const [placeId, photos] = groups[next++];
      const venue = await googleVenue(key, placeId).catch(() => null);
      if (signal.aborted) break;
      if (venue?.point) for (const photo of photos) points.push({ ...venue.point, id: photo.id, label: photo.label || venue.label });
    }
  });
  await Promise.race([Promise.all(workers), timeout]);
  signal.removeEventListener("abort", stop!);
  return points;
}

export async function openGooglePlaceMap(key: string, container: HTMLElement, center: Point, zoom: number,
  pin: (point: Point) => void, failure: () => void, signal: AbortSignal) {
  configure(key);
  const { Map } = await importLibrary("maps");
  const { Marker } = await importLibrary("marker");
  signal.throwIfAborted();
  if (rejected) throw new Error("Google map unavailable");
  const map = new Map(container, { center: coordinate(center), zoom, streetViewControl: false, mapTypeControl: false,
    fullscreenControl: false, gestureHandling: "cooperative", clickableIcons: false, draggableCursor: "crosshair" });
  const marker = new Marker({ draggable: true, title: "Photo location" });
  const mapClick = map.addListener("click", (event: google.maps.MapMouseEvent) => { if (event.latLng) pin(point(event.latLng)); });
  const moved = marker.addListener("dragend", () => {
    const position = marker.getPosition();
    if (position) pin(point(position));
  });
  listeners.add(failure);
  return {
    mark(position: Point | null) {
      marker.setMap(position ? map : null);
      if (position) marker.setPosition(coordinate(position));
    },
    find: (text: string, near?: Point) => searchWorldwidePlaces(key, text, near),
    show(place: GooglePlace) {
      if (place.viewport) map.fitBounds(place.viewport, 24);
      else { map.setCenter(place.location); map.setZoom(15); }
    },
    async address(position: Point) {
      return (await mapConfiguration()).placeProvider === "geoapify" ? "" : googlePlaceLabel(key, position);
    },
    area() {
      const center = map.getCenter();
      const bounds = map.getBounds();
      if (!center || !bounds) return null;
      const sw = bounds.getSouthWest(), ne = bounds.getNorthEast();
      return { center: point(center), bounds: [sw.lat(), ne.lat(), sw.lng(), ne.lng()] as [number, number, number, number] };
    },
    destroy() {
      listeners.delete(failure);
      mapClick.remove(); moved.remove(); marker.setMap(null);
      container.replaceChildren();
    },
  };
}

export async function openGooglePhotoMap(key: string, container: HTMLElement, points: MapPhoto[],
  pick: (assets: string[]) => void, failure: () => void, signal: AbortSignal, visible?: (assets: string[]) => void, start?: Point) {
  configure(key);
  const [{ Map, OverlayView }, { LatLng, LatLngBounds, Size }, { Marker }] = await Promise.all([
    importLibrary("maps"), importLibrary("core"), importLibrary("marker"),
  ]);
  signal.throwIfAborted();
  if (rejected) throw new Error("Google map unavailable");
  const map = new Map(container, { zoom: start ? 14 : 11, center: coordinate(start ?? points[0] ?? { latitude: -37.81, longitude: 144.96 }),
    streetViewControl: false, mapTypeControl: false, fullscreenControl: false, maxZoom: 18, gestureHandling: "cooperative",
    styles: [{ featureType: "poi", stylers: [{ visibility: "off" }] }, { featureType: "transit", stylers: [{ saturation: -55 }] }] });
  let photos = points;
  let positioned = Boolean(start);
  let markers: (() => void)[] = [];
  function clear() {
    for (const cleanup of markers) cleanup();
    markers = [];
  }
  function draw() {
    clear();
    const bounds = map.getBounds?.();
    const inView = bounds ? photos.filter((photo) => bounds.contains(coordinate(photo))) : photos;
    if (bounds || !map.getBounds) visible?.(inView.map(({ id }) => id));
    const step = 360 * 65 / (256 * 2 ** (map.getZoom() ?? 11));
    const groups = globalThis.Map.groupBy(inView, ({ latitude, longitude }) => `${Math.floor(latitude / step)}:${Math.floor(longitude / step)}`);
    for (const group of groups.values()) {
      const [first] = group;
      const count = group.length;
      const title = first.label ? `${first.label} · ${count} ${count === 1 ? "photo" : "photos"}` : `Show ${count} ${count === 1 ? "photo" : "photos"}`;
      const select = () => pick(group.map(({ id }) => id));
      const url = "/api/photos/" + first.id + "/thumbnail";
      if (OverlayView && LatLng) {
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "map-photo-pin";
        pin.setAttribute("aria-label", title);
        const image = document.createElement("img");
        image.alt = "";
        image.src = url;
        pin.append(image);
        if (count > 1) {
          const badge = document.createElement("span");
          badge.textContent = String(count);
          pin.append(badge);
        }
        pin.addEventListener("click", select);
        const overlay = new OverlayView();
        overlay.onAdd = () => overlay.getPanes()?.overlayMouseTarget.append(pin);
        overlay.onRemove = () => pin.remove();
        overlay.draw = () => {
          const position = overlay.getProjection().fromLatLngToDivPixel(new LatLng(coordinate(first)));
          if (position) { pin.style.left = position.x + "px"; pin.style.top = position.y + "px"; }
        };
        OverlayView.preventMapHitsAndGesturesFrom(pin);
        overlay.setMap(map);
        markers.push(() => overlay.setMap(null));
        continue;
      }
      const marker = new Marker({ map, position: coordinate(first), icon: { url, scaledSize: new Size(48, 42) },
        label: count > 1 ? String(count) : undefined, title: first.label || (count > 1 ? `${count} photos` : "Open photo") });
      const click = marker.addListener("click", select);
      markers.push(() => { click.remove(); marker.setMap(null); });
    }
  }
  const idle = map.addListener("idle", draw);
  function setPhotos(next: MapPhoto[]) {
    photos = next;
    if (!positioned && photos.length) {
      positioned = true;
      if (photos.length > 1) {
        const bounds = new LatLngBounds();
        for (const photo of photos) bounds.extend(coordinate(photo));
        map.fitBounds(bounds, 44);
      } else map.setCenter(coordinate(photos[0]));
    }
    draw();
  }
  setPhotos(points);
  listeners.add(failure);
  return {
    find: (text: string, near?: Point) => searchWorldwidePlaces(key, text, near),
    setPhotos,
    centre(position: Point) { positioned = true; map.setCenter(coordinate(position)); map.setZoom(14); if (!map.getBounds) draw(); },
    show(place: GooglePlace) {
      positioned = true;
      if (place.viewport) map.fitBounds(place.viewport, 30);
      else { map.setCenter(place.location); map.setZoom(14); }
      if (!map.getBounds) draw();
    },
    destroy() { listeners.delete(failure); idle.remove(); clear(); container.replaceChildren(); },
  };
}
