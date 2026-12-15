export function rememberedName(title: string) {
  return /^(?:Untitled memory|Undated (?:memory|photos)|(?:Trip to|Photos from)\b|\d{4}-\d{2}-\d{2}\b)/iu.test(title.trim())
    ? "" : title.trim();
}
