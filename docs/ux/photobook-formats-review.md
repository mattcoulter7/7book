# Photobook sizes and page design

## Intent and interaction

- Choose the printed size from one **Book size** dropdown in Book pages. Save it as soon as it is chosen, reflow the preview, keep the current photo selections and recalculate the print warnings. Keep the previous proof visible while the new one loads and restore the saved size if the change fails.
- Keep a warm paper palette, restrained cover typography and small place captions. Use a binding margin, tighter photo spacing and a mix of edge-to-edge, inset and collage pages. A printed photo page contains photos from one memory.
- Match the eight Australian VistaPrint hardcover size choices. Existing books retain their 10 × 8-inch size. New books start at 28 × 21 cm. Explain the print handoff beside the downloads.

## Verification

- Production build, typecheck and 44 unit tests passed. The layout checks cover all sizes, with mixed-aspect photos, a map, a cover, captions and print resolution.
- `evals/photobook-formats.ts --renderer` passed on the production app. Chromium covered desktop and mobile, keyboard and touch, reduced motion, a live portrait page turn, a rejected save, restored keyboard focus and reload. Firefox and WebKit checked preview proportions. Changing size retained the photo selection, and an earlier export retained its portrait dimensions. The real renderer published the JPEG archive, which downloaded for the owner and returned 404 to a signed-out request.
- `evals/photobook-render.ts` rendered all eight VistaPrint presets plus the legacy format. It verified PDF dimensions and page order, 300 PPI PNG and JPEG output, and clean artwork at the raster edges. The 16-page legacy proof retained its trim, embedded fonts and full-size image objects.
- The independent reviewer reproduced an edge-rendering issue and a keyboard focus issue, then observed both fixes pass. The review also checked 1,512 frame and text rectangles and the share of page area awarded to stronger photos in mixed-aspect collages.

### Screenshots

- [28 × 21 cm landscape](screenshots/photobook-formats/28x21-1440.png)
- [21 × 21 cm square](screenshots/photobook-formats/21x21-1440.png) and [enlarged on a phone](screenshots/photobook-formats/21x21-enlarged-390.png)
- [21 × 28 cm portrait](screenshots/photobook-formats/21x28-1440.png)
- [Book size setting on a phone](screenshots/photobook-formats/size-control-390.png)

The screenshots use synthetic fixture artwork. 7book matches the listed Australian trim sizes and exports page images for import. The printer's editor handles cover placement, bleed, binding and ordering. A live upload and physical print were outside this verification. The JPEGs target VistaPrint's recommended file size while retaining print dimensions. Very detailed XL pages can be larger. [VistaPrint Australia photo books](https://www.vistaprint.com.au/photo-gifts/hardcover-photo-books)
