# One place per memory

The capture date, camera location and photo similarity still form provisional memories. Independently confirmed venues refine them later. A clear split leaves its visits in the original trip and keeps previous picks, pins and photo edits. The original memory keeps its note and unclear photos. A new visit that inherited no picks gets its own automatic picks when the original had photos selected. Undo restores the previous arrangement without repeating the same split on the same venue evidence.

Google Places supports refreshed IDs and acknowledges that a venue may have several IDs. 7book checks the identity returned by Place Details and compares live listing names and addresses when IDs differ. Identical aliases can stay together. Similar listings, conflicting evidence and nearby venues without a decisive comparison are presented for review. Historical photos keep their original place when a business has moved. The book stores its venue decisions and the IDs, while Google listing names, addresses and points stay in the live browser lookup.

- [Google’s Place ID guidance](https://developers.google.com/maps/documentation/places/web-service/place-id)
- [Google Places details and moved locations](https://developers.google.com/maps/documentation/places/web-service/place-details)
- [Google Places content handling](https://developers.google.com/maps/documentation/places/web-service/policies)

## Verification

The venue comparison unit tests exercise aliases and uncertainty. The browser regression uses an isolated database and mocked live Places responses to verify automatic splitting into three places inside one trip, alias coalescing, pick and pin preservation, photo counts, print coverage, and Undo across reload. The production preflight compared the saved IDs for the reported visit on the site's configured Google Maps browser origin.
