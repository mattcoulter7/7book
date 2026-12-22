import type { GalleryPhoto } from "@7book/domain/account-gallery";

export type GalleryGrouping = "date" | "upload" | "matches" | "book" | "memory" | "place" | "all";

export function layoutGallery(photos: GalleryPhoto[], width: number, grouping: GalleryGrouping = "date",
  books: { id: string; title: string }[] = [], bookFilter?: string, browseCards = false) {
  const gap = 10;
  const target = width<480?Math.round((width-gap)/2*.85):190;
  const ratio = (photo: GalleryPhoto) => photo.width && photo.height
    ? Math.min(2.1, Math.max(.7, photo.width / photo.height)) : 4 / 3;

  const bookNames = new Map(books.map(({ id, title }) => [id, title]));
  const labels = new Map<string, string>();
  function keys(photo: GalleryPhoto) {
    const memberships = grouping === "book" ? photo.projects.filter((id) => !bookFilter || bookFilter === id)
      .map((id) => ({ id, title: bookNames.get(id) ?? "Photo book" }))
      : grouping === "memory" ? (photo.memories ?? []).filter(({ project }) => !bookFilter || bookFilter === project)
      : grouping === "place" && photo.placeGroup ? [{ id: photo.placeId ?? photo.placeGroup.normalize("NFC").toLowerCase(), title: photo.placeGroup }] : [];
    if (memberships.length) return memberships.map(({ id, title }) => { labels.set(id, title); return id; });
    return [grouping === "matches" || grouping === "all" ? grouping : grouping === "date" ? photo.day ?? "unknown"
      : grouping === "upload" ? photo.upload?.id ?? "unknown-upload" : "unassigned"];
  }
  const groups = [...Map.groupBy(photos.flatMap((photo) => keys(photo).map((key) => ({ key, photo }))), ({ key }) => key)]
    .map(([key, items]) => [key, items.map(({ photo }) => photo)] as const);
  if (grouping === "upload") groups.sort(([a, first], [b, second]) =>
    (Date.parse(second[0].upload?.at ?? "") || 0) - (Date.parse(first[0].upload?.at ?? "") || 0) || a.localeCompare(b));
  if (["book", "memory", "place"].includes(grouping)) groups.sort(([a], [b]) =>
    Number(a === "unassigned") - Number(b === "unassigned") || (labels.get(a) ?? "").localeCompare(labels.get(b) ?? ""));

  return groups.map(([key, items]) => {
    if (browseCards) {
      const columns = width >= 980 ? 5 : width >= 620 ? 3 : 2;
      const spacing = width >= 980 ? 14 : 11;
      const size = Math.max(1, Math.floor((width - (columns - 1) * spacing) / columns));
      const rows = [];
      for (let start = 0; start < items.length; start += columns) {
        rows.push({ height: size, tiles: items.slice(start, start + columns).map(photo => ({ photo, width: size })) });
      }
      return { key, label: labels.get(key), day: items[0].day, upload: items[0].upload, photos: items, width, rows };
    }
    const ideal = items.map((photo) => ({ photo, width: Math.min(width, Math.round(ratio(photo) * target)) }));
    const natural = ideal.reduce((sum, item) => sum + item.width + gap, -gap);
    const groupWidth = width;
    const rows: { height: number; tiles: typeof ideal }[] = [];
    let tiles: typeof ideal = [];
    let used = 0;
    function finish(justify: boolean) {
      if (!tiles.length) return;
      const gaps = (tiles.length - 1) * gap;
      const scale = justify && tiles.length > 1 ? Math.min(1.14, (groupWidth - gaps) / (used - gaps)) : 1;
      rows.push({ height: Math.round(target * scale), tiles: tiles.map((item) => ({ ...item, width: Math.floor(item.width * scale) })) });
      tiles = [];
      used = 0;
    }
    for (const item of ideal) {
      if (tiles.length && used + gap + item.width > groupWidth) {
        const squeezed = (groupWidth - tiles.length * gap) / (used - (tiles.length - 1) * gap + item.width);
        if (squeezed >= .8) {
          tiles.push(item);
          used += gap + item.width;
          finish(true);
          continue;
        }
        finish(true);
      }
      used += (tiles.length ? gap : 0) + item.width;
      tiles.push(item);
    }
    finish(false);
    return { key, label: labels.get(key), day: items[0].day, upload: items[0].upload, photos: items, width: groupWidth, rows };
  });
}
