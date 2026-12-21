import { hasPhotoExtension } from "./photos";

export const contextProducts = ["timeline", "calendar", "reservations", "saved", "places", "mymaps", "aliases", "maps-activity"] as const;
export type ContextProduct = typeof contextProducts[number];
export type ContextScope = "batch" | "book" | "library";
export type ContextOverview = {
  library: boolean;
  checking:boolean;
  batches: { id: string; name: string; photos: number }[];
  sources: { id: string; scope: ContextScope; product: ContextProduct; format: string; coverage_start: string | null; coverage_end: string | null;
    records: number; batch_name: string | null; book_title:string|null; placed: number; changed: number; overlap_days: string[] }[];
  uploads: { id: string; name: string; result: { products: ContextProduct[]; excludedProducts?:ContextProduct[]; sources: { product: ContextProduct; records: number; skipped: number; duplicate: boolean; sourceId?: string }[]; status: string } }[];
};
export const contextAccept = ".json,.ics,.csv,.geojson,.kml,.kmz,.html,.zip";
export const maxContextBytes = 512 * 1024 ** 2;
export const maxSmallContextBytes = 16 * 1024 ** 2;
export const contextLabel: Record<ContextProduct, string> = {
  timeline: "Timeline", calendar: "Calendar", reservations: "Reservations", saved: "Saved places",
  places: "Maps places", mymaps: "My Maps", aliases: "Map labels", "maps-activity": "Maps activity",
};

const tidy = (value: string) => value.normalize("NFC").toLowerCase().trim();
const productFolders: Record<string, ContextProduct | "photos"> = {
  "google photos": "photos", "timeline": "timeline", "location history": "timeline", "location history (timeline)": "timeline",
  "semantic location history": "timeline", "calendar": "calendar", "purchases & reservations": "reservations",
  "purchases and reservations": "reservations", "saved": "saved", "maps (your places)": "places", "my maps": "mymaps", "maps": "aliases",
};

function pathProduct(parts: string[]) {
  const folders = parts.slice(0, -1).map(tidy);
  const takeout = folders.indexOf("takeout");
  const product = folders[takeout >= 0 ? takeout + 1 : 0];
  if (product === "my activity") return folders[takeout >= 0 ? takeout + 2 : 1] === "maps" ? "maps-activity" : "unrelated";
  return productFolders[product] ?? (takeout >= 0 ? "unrelated" : null);
}

export function isTakeoutPath(path: string) {
  const parts = path.split("/");
  return parts.some((part) => tidy(part) === "takeout") || pathProduct(parts) === "photos";
}
export function isTakeoutProductPath(path: string) {
  const parts = path.split("/");
  return pathProduct(parts) !== null || ["mail","drive","chrome","chat","keep","contacts","search","google pay","home","nest","my activity"].includes(tidy(parts[0]));
}

export function standaloneContextProduct(name: string): ContextProduct | null {
  const lower = tidy(name);
  if (/\.ics$/u.test(lower)) return "calendar";
  if (/^(timeline|location.history|records|\d{4}_[a-z]+)\.json$/u.test(lower)) return "timeline";
  if (/reservations?[^/]*\.json$/u.test(lower)) return "reservations";
  if (/\.kml$|\.kmz$/u.test(lower)) return "mymaps";
  if (/\.geojson$/u.test(lower)) return "places";
  if (/\.csv$/u.test(lower)) return "saved";
  if (/^(?:saved|starred|places|reviews)[^/]*\.json$/u.test(lower)) return "places";
  if (/^(?:my.?activity|maps.?activity)[^/]*\.(?:json|html)$/u.test(lower)) return "maps-activity";
  if (/^(?:labelled|labeled|pinned|aliases)[^/]*\.json$/u.test(lower)) return "aliases";
  return null;
}

export type ArchiveKind = { kind: "photo" | "sidecar" | "unrelated" | "unsupported" } | { kind: "context"; product: ContextProduct };

export function classifyTakeoutEntry(path: string, takeout: boolean, standalone = false): ArchiveKind {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  const product = standalone ? standaloneContextProduct(name) : pathProduct(parts);
  const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
  if (product === "unrelated" || takeout && !product) return { kind: "unrelated" };
  if (product && product !== "photos") {
    const supported = product === "calendar" ? ext === ".ics"
      : product === "mymaps" ? [".kml", ".kmz", ".csv"].includes(ext)
      : product === "maps-activity" ? [".json", ".html"].includes(ext)
      : product === "saved" || product === "places" || product === "aliases" ? [".json", ".geojson", ".csv"].includes(ext)
      : ext === ".json";
    if (supported) return { kind: "context", product };
    if (takeout || standalone) return { kind: "unsupported" };
  }
  if (standalone) return { kind: "unsupported" };
  if (product === "photos" && parts.some((part) => /^(?:trash|thumbnails?|attachments?)$/iu.test(part))) return { kind: "unrelated" };
  if (hasPhotoExtension(name)) return { kind: "photo" };
  if (/\.(?:json|xmp)$/iu.test(name)) return { kind: "sidecar" };
  return { kind: "unsupported" };
}
