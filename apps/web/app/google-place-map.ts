import { importLibrary, setOptions } from "@googlemaps/js-api-loader";

type Point = { latitude: number; longitude: number };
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

export async function googlePlaceLabel(key: string, position?: Point, placeId?: string) {
  configure(key);
  if (placeId) {
    const { Place } = await importLibrary("places");
    const { place } = await new Place({ id: placeId }).fetchFields({ fields: ["displayName", "formattedAddress"] });
    return place.displayName || place.formattedAddress || "";
  }
  if (!position) return "";
  const { Geocoder } = await importLibrary("geocoding");
  const { results } = await new Geocoder().geocode({ location: coordinate(position), fulfillOnZeroResults: true });
  return results[0]?.formatted_address ?? "";
}

export async function googleVenue(key: string, placeId: string) {
  configure(key);
  const { Place } = await importLibrary("places");
  const { place } = await new Place({ id: placeId }).fetchFields({ fields: ["displayName", "formattedAddress", "location"] });
  return { label: place.displayName || place.formattedAddress || "", point: place.location ? point(place.location) : null };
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
    async find(text: string, near?: Point): Promise<GooglePlace[]> {
      const { Place } = await importLibrary("places");
      const { places } = await Place.searchByText({ textQuery: text, maxResultCount: 6,
        fields: ["id", "displayName", "formattedAddress", "location", "viewport", "attributions"],
        locationBias: near ? { center: coordinate(near), radius: 10_000 } : undefined });
      return places.flatMap((place) => place.displayName && place.location ? [{ id: place.id, name: place.displayName,
        address: place.formattedAddress ?? null, location: place.location, viewport: place.viewport ?? null, attributions: place.attributions ?? [] }] : []);
    },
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

export async function openGooglePhotoMap(key: string, container: HTMLElement, points: (Point & { id: string; label: string })[],
  pick: (assets: string[]) => void, failure: () => void, signal: AbortSignal) {
  configure(key);
  const [{ Map }, { LatLngBounds, Size }, { Marker }] = await Promise.all([
    importLibrary("maps"), importLibrary("core"), importLibrary("marker"),
  ]);
  signal.throwIfAborted();
  if (rejected) throw new Error("Google map unavailable");
  const map = new Map(container, { zoom: 11, center: coordinate(points[0]), streetViewControl: false,
    mapTypeControl: false, fullscreenControl: false, maxZoom: 18, gestureHandling: "cooperative" });
  let markers: { marker: google.maps.Marker; click: google.maps.MapsEventListener }[] = [];
  function clear() {
    for (const { marker, click } of markers) { click.remove(); marker.setMap(null); }
    markers = [];
  }
  function draw() {
    clear();
    const step = 180 / 2 ** ((map.getZoom() ?? 11) + 4);
    const groups = globalThis.Map.groupBy(points, ({ latitude, longitude }) => `${Math.floor(latitude / step)}:${Math.floor(longitude / step)}`);
    for (const group of groups.values()) {
      const [first] = group;
      const count = group.length;
      const marker = new Marker({ map, position: coordinate(first),
        icon: count === 1 ? { url: "/api/photos/" + first.id + "/thumbnail", scaledSize: new Size(38, 29) } : undefined,
        label: count > 1 ? String(count) : undefined, title: first.label || (count > 1 ? `${count} photos` : "Open photo") });
      markers.push({ marker, click: marker.addListener("click", () => pick(group.map(({ id }) => id))) });
    }
  }
  const zoomed = map.addListener("zoom_changed", draw);
  const bounds = new LatLngBounds();
  for (const point of points) bounds.extend(coordinate(point));
  if (points.length > 1) map.fitBounds(bounds, 36);
  draw();
  listeners.add(failure);
  return () => { listeners.delete(failure); zoomed.remove(); clear(); container.replaceChildren(); };
}
