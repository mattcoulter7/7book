import type { ReviewCard } from "@7book/domain/photo-review";

export const suggestionGuide = {
  gps: { label: "Place from camera pin", description: "Looks up a venue or locality near the coordinates recorded with the photo." },
  text: { label: "Place from text in the photo", description: "Searches for a place mentioned in readable text, such as a sign or storefront. A camera pin can narrow the search." },
  similar: { label: "Place from a similar photo", description: "Uses a saved place from a visually similar photo taken on the same day or a nearby day." },
  version: { label: "Place from another version", description: "Uses the saved place from a matching copy or version of the same photo." },
  memory: { label: "Place from this memory", description: "Suggests the memory’s confirmed place when the photo fits the capture times of the other photos in that memory." },
  place: { label: "Place from a nearby photo", description: "Uses a saved place from another photo taken around the same time in the same memory. Agreeing photos strengthen the suggestion." },
  calendar: { label: "Google Calendar", description: "Checks timed events on connected calendars and compares their venues with the photo’s time, location or visible clues." },
  date: { label: "Capture date or time", description: "Uses a linked copy, a near-identical photo or consistent dates from the memory. An exact time requires stronger evidence." },
  rotation: { label: "Rotation", description: "Suggests an upright orientation when the image analysis finds strong visual clues." },
  move: { label: "Memory move", description: "Suggests moving a photo to another memory in the same trip when time, place or visual similarity support the move." },
  placeConflict: { label: "Conflicting places", description: "Brings competing destinations together with their evidence so you can choose the right one or pick another place." },
  exception: { label: "Photo issues", description: "Flags missing or conflicting details, unreadable files, unavailable originals and photos that may print poorly." },
} satisfies Record<ReviewCard["type"], { label: string; description: string }>;
