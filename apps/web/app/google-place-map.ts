import { importLibrary, setOptions } from "@googlemaps/js-api-loader";

export type Point = { latitude: number; longitude: number };
type MapPhoto = Point & { id: string; label: string };
export type GooglePlace = {
  id?: string;
  name: string; address: string | null; location: google.maps.LatLng; viewport: google.maps.LatLngBounds | null;
  attributions: google.maps.places.Attribution[];
};
const coordinate = (value: Point): google.maps.LatLngLiteral => ({ lat: value.latitude, lng: value.longitude });
const point = (value: google.maps.LatLng): Point => ({ latitude: value.lat(), longitude: value.lng() });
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

let mapConfig: Promise<string | null> | undefined;
export function googleMapsKey() {
  return mapConfig ??= fetch("/api/map?config=1").then(async (response) => {
    if (!response.ok) throw new Error("Map unavailable");
    const { googleMapsBrowserKey } = await response.json();
    return googleMapsBrowserKey ?? null;
  }).catch((error) => { mapConfig = undefined; throw error; });
}

export type PlaceOption = { id: string; label: string; address: string; point: Point };
const pendingLookups = new Map<string, Promise<PlaceOption[]>>();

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
    const option = (place: google.maps.places.Place): PlaceOption[] => place.id && place.displayName && place.location
      ? [{ id: place.id, label: place.displayName, address: place.formattedAddress ?? "", point: point(place.location) }] : [];
    if (text) {
      const { Place } = await importLibrary("places");
      const { places } = await Place.searchByText({ textQuery: text, maxResultCount: 6, fields: ["id", "displayName", "formattedAddress", "location"],
        locationBias: near ? { center: coordinate(near), radius: atPin ? 1_000 : 25_000 } : undefined });
      const matches = places.flatMap(option);
      if (matches.length || !atPin) return matches;
    }
    if (!near) return [];
    if (!atPin) return reversePlaces(near);
    const [address, nearby] = await Promise.allSettled([reversePlaces(near), (async () => {
      const { Place, SearchNearbyRankPreference } = await importLibrary("places");
      const { places } = await Place.searchNearby({ fields: ["id", "displayName", "formattedAddress", "location"],
        locationRestriction: { center: coordinate(near), radius: 30 }, rankPreference: SearchNearbyRankPreference.DISTANCE,
        maxResultCount: 5 });
      return places.flatMap(option);
    })()]);
    if (address.status === "rejected" && nearby.status === "rejected") throw address.reason;
    const options = [...(nearby.status === "fulfilled" ? nearby.value : []), ...(address.status === "fulfilled" ? address.value : [])];
    return [...new Map(options.map((place) => [place.id, place])).values()];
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
  const { place } = await new Place({ id: placeId }).fetchFields({ fields: ["displayName", "formattedAddress", "location"] });
  return { label: place.displayName || place.formattedAddress || "", point: place.location ? point(place.location) : null };
}

const recentVenues = new globalThis.Map<string, { value: ReturnType<typeof readVenue>; expires: number }>();
export function googleVenue(key: string, placeId: string) {
  const current = recentVenues.get(placeId);
  const now = Date.now();
  if (current && current.expires > now) return current.value;
  if (recentVenues.size >= 256) recentVenues.delete(recentVenues.keys().next().value!);
  const value = readVenue(key, placeId).catch((error: unknown) => {
    if (recentVenues.get(placeId)?.value === value) recentVenues.delete(placeId);
    throw error;
  });
  recentVenues.set(placeId, { value, expires: now + 120_000 });
  return value;
}

async function findPlaces(text: string, near?: Point): Promise<GooglePlace[]> {
  const { Place } = await importLibrary("places");
  const { places } = await Place.searchByText({ textQuery: text, maxResultCount: 6,
    fields: ["id", "displayName", "formattedAddress", "location", "viewport", "attributions"],
    locationBias: near ? { center: coordinate(near), radius: 10_000 } : undefined });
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
    find: findPlaces,
    show(place: GooglePlace) {
      if (place.viewport) map.fitBounds(place.viewport, 24);
      else { map.setCenter(place.location); map.setZoom(15); }
    },
    async address(position: Point) {
      return googlePlaceLabel(key, position);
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
    find: findPlaces,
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
