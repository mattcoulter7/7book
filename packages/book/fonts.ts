import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { create } from "fontkit";

const requireFromRepo = createRequire(process.cwd() + "/package.json");
export const fontFiles = [
  { family: "7book Title", package: "@fontsource/fraunces", font: "fraunces", weight: 600 },
  { family: "7book Body", package: "@fontsource/dm-sans", font: "dm-sans", weight: 400 },
].flatMap((font) => ["latin", "latin-ext", "vietnamese"].map((subset) => ({
  ...font, subset,
  data: readFileSync(requireFromRepo.resolve(font.package + "/files/" + font.font + "-" + subset + "-" + font.weight + "-normal.woff2")),
})));

export const fontHashes = Object.fromEntries(fontFiles.map((file) => [
  file.font + "-" + file.subset, createHash("sha256").update(file.data).digest("hex"),
]));
const fonts = fontFiles.map((file) => ({ ...file, layout: create(file.data) }));
export function measure(line: string, size: number, family: "title" | "body") {
  const sections = fonts.filter((file) => file.font === (family === "title" ? "fraunces" : "dm-sans"));
  const basic = sections[0].layout;
  if ("hasGlyphForCodePoint" in basic && Array.from(line).every((character) => basic.hasGlyphForCodePoint(character.codePointAt(0)!))) {
    return basic.layout(line).advanceWidth * size / basic.unitsPerEm;
  }
  return Array.from(line).reduce((total, character) => {
    for (const { layout } of sections) {
      const code = character.codePointAt(0)!;
      if ("hasGlyphForCodePoint" in layout && layout.hasGlyphForCodePoint(code)) {
        return total + layout.glyphForCodePoint(code).advanceWidth * size / layout.unitsPerEm;
      }
    }
    return total + size * 1.1;
  }, 0);
}
