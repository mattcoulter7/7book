import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { create } from "fontkit";

const requireFromRepo = createRequire(process.cwd() + "/package.json");
export const fontFiles = [
  { family: "7book Title", package: "@fontsource/fraunces", font: "fraunces", weight: 600, subsets: ["latin", "latin-ext", "vietnamese"] },
  { family: "7book Body", package: "@fontsource/dm-sans", font: "dm-sans", weight: 400, subsets: ["latin", "latin-ext"] },
].flatMap((font) => font.subsets.map((subset) => {
  const file = `${font.weight}.css`;
  const css = readFileSync(requireFromRepo.resolve(`${font.package}/${file}`), "utf8");
  const stem = `${font.font}-${subset}-${font.weight}-normal`;
  const face = css.split("}").find((block) => block.includes(`/files/${stem}.woff2`));
  const unicodeRange = face?.match(/unicode-range:\s*([^;]+);/)?.[1];
  if (!unicodeRange) throw new Error(`Missing font coverage in ${font.package}/${file}`);
  return { ...font, subset, unicodeRange, data: readFileSync(requireFromRepo.resolve(
    `${font.package}/files/${stem}.woff2`,
  )) };
}));

export const bundledFontCss = fontFiles.map(({ family, data, unicodeRange }) =>
  `@font-face{font-family:'${family}';src:url(data:font/woff2;base64,${data.toString("base64")}) format('woff2');unicode-range:${unicodeRange};}`
).join("\n");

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
