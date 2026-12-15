import type { Page } from "playwright";

export async function waitForPhotoImage(page: Page, selector: string) {
  await page.waitForFunction((selector) => {
    const image = document.querySelector<HTMLImageElement>(selector);
    return Boolean(image?.complete && image.naturalWidth > 0);
  }, selector);
}

export const googleMapsScript = /^https:\/\/maps\.googleapis\.com\/maps\/api\/js\?/u;
export function googleMapsFixture({
  place = "Fixture Google Café",
  latitude = -37.83,
  longitude = 144.98,
  overlays = false,
  secondPlace = "",
  nearby = undefined as { longitude: number; minRadius: number; places: { id: string; label: string; latitude: number; longitude: number; types: string[] }[] } | undefined,
  venueDetails = {} as Record<string, { label: string; address: string; latitude: number; longitude: number; canonical?: string }>,
} = {}) {
  return `(() => {
const maps = window.google.maps;
const resolve = maps.__ib__;
const spot = { lat: () => ${latitude}, lng: () => ${longitude} };
class Map {
  constructor(element, options) {
    this.element = element;
    this.center = options?.center || { lat: spot.lat(), lng: spot.lng() };
    this.listeners = {};
    const fixture = document.createElement('button');
    fixture.type = 'button';
    fixture.textContent = 'Set test map pin';
    fixture.style.cssText = 'margin: 100px auto; display: block';
    fixture.onclick = () => this.click?.({ latLng: spot });
    if (element.getAttribute('aria-label') !== 'Map with photo pins') element.appendChild(fixture);
    else {
      const pan = document.createElement('button');
      pan.type = 'button';
      pan.textContent = 'Pan map north';
      pan.onclick = () => this.setCenter({ lat: spot.lat() + .35, lng: spot.lng() });
      element.appendChild(pan);
    }
  }
  addListener(kind, callback) {
    if (kind === 'click') this.click = callback;
    this.listeners[kind] = callback;
    return { remove: () => delete this.listeners[kind] };
  }
  setCenter(point) {
    window.googleMapMoved = true;
    this.center = { lat: typeof point.lat === 'function' ? point.lat() : point.lat, lng: typeof point.lng === 'function' ? point.lng() : point.lng };
    this.expanded = undefined;
    this.listeners.idle?.();
  }
  setZoom() {}
  getZoom() { return 12; }
  fitBounds(bounds) { this.expanded = bounds?.points; this.listeners.idle?.(); }
  getCenter() { return { lat: () => this.center.lat, lng: () => this.center.lng }; }
  getBounds() {
    const points = this.expanded?.length ? this.expanded : [this.center];
    const sw = { lat: Math.min(...points.map(p => p.lat)) - .06, lng: Math.min(...points.map(p => p.lng)) - .06 };
    const ne = { lat: Math.max(...points.map(p => p.lat)) + .06, lng: Math.max(...points.map(p => p.lng)) + .06 };
    return { contains: p => p.lat >= sw.lat && p.lat <= ne.lat && p.lng >= sw.lng && p.lng <= ne.lng,
      getSouthWest: () => ({lat:() => sw.lat,lng:() => sw.lng}), getNorthEast: () => ({lat:() => ne.lat,lng:() => ne.lng}) };
  }
}
class Size { constructor(width,height) { this.width=width;this.height=height; } }
class LatLngBounds { points = []; extend(point) { this.points.push(point); } }
class LatLng {
  constructor(position) { this.position = position; }
}
class OverlayView {
  setMap(map) {
    this.map = map;
    if (map) { this.onAdd(); this.draw(); } else this.onRemove();
  }
  getPanes() { return { overlayMouseTarget: this.map.element }; }
  getProjection() {
    return { fromLatLngToDivPixel: point => {
      const bounds = this.map.getBounds(), sw = bounds.getSouthWest(), ne = bounds.getNorthEast();
      const {lat,lng} = point.position;
      const element = this.map.element.getBoundingClientRect();
      return { x: (lng-sw.lng())/(ne.lng()-sw.lng())*element.width, y: (ne.lat()-lat)/(ne.lat()-sw.lat())*element.height };
    } };
  }
  static preventMapHitsAndGesturesFrom() {}
}
class Marker {
  constructor(options) {
    if (!options.map) return;
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.textContent = 'Photo pin';
    this.button.style.cssText = 'margin: 100px auto; display: block';
    options.map.element.append(this.button);
  }
  addListener(type, listener) { if (type === 'click' && this.button) this.button.onclick = listener; return { remove() {} }; }
  setMap(map) { if (!map) this.button?.remove(); }
  setPosition() {}
}
class Place {
  constructor({ id }) { this.id = id; }
  async fetchFields() {
    const override = ${JSON.stringify(venueDetails)}[this.id];
    if (override) return { place: { id: override.canonical ?? this.id, displayName: override.label, formattedAddress: override.address,
      location: { lat: () => override.latitude, lng: () => override.longitude } } };
    if (this.id === 'fixture-nimbo') {
      window.googlePlaceResolved = (window.googlePlaceResolved || 0) + 1;
      return { place: { id: this.id, displayName: 'Nimbo Melbourne', formattedAddress: '14 Fixture Walk', location: spot } };
    }
    if (this.id !== 'fixture-cafe') throw new Error('Unknown fixture place');
    window.googlePlaceResolved = (window.googlePlaceResolved || 0) + 1;
    return { place: { id: this.id, displayName: ${JSON.stringify(place)}, formattedAddress: '24 Fixture Walk', location: spot } };
  }
  static async searchNearby(input) {
    window.googleNearbyRequest = input;
    const nearby = ${JSON.stringify(nearby)};
    if (nearby && input.locationRestriction.center.lng === nearby.longitude) {
      (window.googleNearbyRadii ??= []).push(input.locationRestriction.radius);
      return { places: input.locationRestriction.radius < nearby.minRadius ? [] : nearby.places.map((place) => ({
        id: place.id, displayName: place.label, primaryType: place.types[0], types: place.types,
        location: { lat: () => place.latitude, lng: () => place.longitude },
      })) };
    }
    const second = ${JSON.stringify(secondPlace)};
    return { places: [{ id: 'fixture-address', displayName: '24 Fixture Walk', formattedAddress: '24 Fixture Walk, Fixture Bay',
        location: spot, types: ['street_address'], primaryType: 'street_address' },
      { id: 'fixture-cafe', displayName: ${JSON.stringify(place)}, formattedAddress: '24 Fixture Walk', location: spot,
        types: ['cafe', 'point_of_interest', 'establishment'], primaryType: 'cafe' },
      ...(second ? [{ id: 'fixture-nearby', displayName: second, formattedAddress: '26 Fixture Walk', location: spot,
        types: ['bakery', 'point_of_interest', 'establishment'], primaryType: 'bakery' }] : [])] };
  }
  static async searchByText(input) {
    window.googlePlaceQuery = input;
    return { places: [
      ...(input.textQuery === 'Nimbo' ? [{ id: 'fixture-nimbo', displayName: 'Nimbo Melbourne', formattedAddress: '14 Fixture Walk', location: spot,
        types: ['store', 'point_of_interest', 'establishment'], primaryType: 'store' }] : []),
      { id: 'fixture-cafe', displayName: ${JSON.stringify(place)}, formattedAddress: '24 Fixture Walk', location: spot, attributions: [],
        types: ['cafe', 'point_of_interest', 'establishment'], primaryType: 'cafe' }] };
  }
}
class Geocoder {
  async geocode(input) {
    window.googleGeocodeRequest = input;
    return { results: [{ formatted_address: '24 Fixture Walk, Fixture Bay', place_id: 'fixture-address' }] };
  }
}
maps.importLibrary = async () => ({ Map, Marker, SearchNearbyRankPreference: { DISTANCE: "DISTANCE" }, Place, Geocoder, LatLngBounds, Size,
  OverlayView: ${overlays} ? OverlayView : undefined, LatLng: ${overlays} ? LatLng : undefined });
resolve();
})();`;
}
