export const maxPhotoBytes = 100 * 1024 * 1024;
export const maxArchiveBytes = 5 * 1024 ** 3;
export const isPhotoArchive = (name: string) => /\.zip$/iu.test(name);
export const takeoutMetadataGroup = (name: string) => /^(takeout-\d{8}t\d{6}z(?:-\d+)*)-\d{3,}\.zip$/iu.exec(name)?.[1].toLowerCase() ?? null;
export const photoAccept = ".jpg,.jpeg,.png,.webp,.heic,.heif";
export const uploadLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const photoPageSize = 24;
export const galleryPhotoLimit = 20_000;
export const galleryPageSize = 600;
export const photoFilters = ["all", "processing", "unassigned", "ready", "failed"] as const;
export type PhotoFilter = typeof photoFilters[number];

export function hasPhotoExtension(name: string) {
  const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
  return photoAccept.split(",").includes(extension);
}

export type BookPhotos = {
  context?: import("./takeout").ContextOverview;
  total: number;
  ready: number;
  queued: number;
  failed: number;
  transferring: number;
  transfers: { id: string; name: string; failed: boolean }[];
  next: string | null;
  photos: Array<{
    id: string;
    name: string;
    state: "queued" | "ready" | "failed";
    thumbnail: boolean;
    issue: string | null;
    reasons: string[];
    status: Exclude<PhotoFilter, "all">;
    progress: number;
    stage: string;
    memory: string | null;
  }>;
};
