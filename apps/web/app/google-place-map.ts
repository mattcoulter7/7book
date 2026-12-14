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
