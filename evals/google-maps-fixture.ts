export const googleMapsScript = /^https:\/\/maps\.googleapis\.com\/maps\/api\/js\?/u;
export function googleMapsFixture({
  place = "Fixture Google Café",
  latitude = -37.83,
  longitude = 144.98,
} = {}) {
  return `(() => {
const maps = window.google.maps;
const resolve = maps.__ib__;
const spot = { lat: () => ${latitude}, lng: () => ${longitude} };
class Map {
  constructor(element) {
    this.element = element;
    const fixture = document.createElement('button');
    fixture.type = 'button';
    fixture.textContent = 'Set test map pin';
    fixture.style.cssText = 'margin: 100px auto; display: block';
    fixture.onclick = () => this.click?.({ latLng: spot });
    if (element.getAttribute('aria-label') !== 'Map with photo pins') element.appendChild(fixture);
  }
  addListener(kind, callback) { if (kind === 'click') this.click = callback; return { remove() {} }; }
  setCenter() { window.googleMapMoved = true; }
  setZoom() {}
  getZoom() { return 12; }
  fitBounds() {}
  getCenter() { return spot; }
}
class Size { constructor(width,height) { this.width=width;this.height=height; } }
class LatLngBounds { extend() {} }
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
    if (this.id !== 'fixture-cafe') throw new Error('Unknown fixture place');
    window.googlePlaceResolved = (window.googlePlaceResolved || 0) + 1;
    return { place: { id: this.id, displayName: ${JSON.stringify(place)}, formattedAddress: '24 Fixture Walk', location: spot } };
  }
  static async searchByText(input) {
    window.googlePlaceQuery = input;
    return { places: [{ id: 'fixture-cafe', displayName: ${JSON.stringify(place)}, formattedAddress: '24 Fixture Walk', location: spot, attributions: [] }] };
  }
}
class Geocoder {
  async geocode(input) {
    window.googleGeocodeRequest = input;
    return { results: [{ formatted_address: '24 Fixture Walk, Fixture Bay' }] };
  }
}
maps.importLibrary = async () => ({ Map, Marker, Place, Geocoder, LatLngBounds, Size });
resolve();
})();`;
}
