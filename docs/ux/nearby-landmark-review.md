# Nearby landmark suggestions

**Scope** Action required, camera-pin place suggestions. Covered UX-030, UX-034 and UX-045.

## Interaction

The existing card searches close to the camera pin first. If that search yields no named place, it looks within 250 m. A landmark appears ahead of its similarly named trailhead or car park. The card shows the approximate distance from the camera pin and links to the suggested place. Apply saves the place ID while preserving camera coordinates. The existing alternative, manual picker and Undo controls remain available.

## Evidence

| Scenario | Input | Observed result |
| --- | --- | --- |
| Reported Raparapahoe Falls pin | Live Google Places, configured deployment origin | There were no results at 35 m. The updated browser code suggested Raparapahoe Falls at about 180 m, followed by its trailhead. |
| Apply and Undo | Chromium at 390 × 844, touch and keyboard, isolated fixture | The named waterfall was first. Touch Apply saved the place ID without storing coordinates as overrides. Keyboard Undo restored the original metadata after reload. The trailhead remained available as an alternative. |
| Existing review journeys | `evals/location-review.ts` | Exercises named businesses, rejected alternatives, the manual picker, and unavailable Maps behavior alongside the waterfall regression. |

The synthetic captures are `nearby-falls-390.png` and `nearby-falls-1440.png` in the browser workflow evidence. The independent review inspected the mobile layout and exercised Apply and Undo against an isolated database. No visual baseline changed.
