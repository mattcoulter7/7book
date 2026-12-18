# UX verification record — Drive and book spreads

Status: PASS for local layout behavior; BLOCKED for live Google Picker authorization until Google Cloud key restrictions are corrected.

Scope: the Book preview, PDF and individual page exports, and the Google Drive import configuration.

## Intent and interaction

- A book with a map opens a facing map spread followed by a facing directory. The directory keeps every saved location and every numbered stop, including distant and unpinned locations. Very small formats or unusually large directories can add facing continuation pages to keep type readable.
- A single-photo page in Fill frames mode reaches the trim. The existing Fit setting preserves the whole image. Printable notes retain their own space, and resolution warnings use the actual crop.
- Drive uses the same web OAuth credential pair across integrations when provided. Existing Calendar credentials remain usable. The Drive scope continues to authorize selected files. The shared project mode avoids revoking other Google grants on Calendar disconnect.
- The existing preview navigation, crop controls and Drive selection flow remain available by keyboard and touch.

## Evidence

| Scenario | Viewport/browser/input | Actual result | Artifact or test | Status |
|---|---|---|---|---|
| 100 pinned stops and three unpinned names | Chromium 390, 768, 1024, 1440 and 1920; Firefox 1440; WebKit 768 | Map and directory each occupy one facing pair; all 103 names present; 100 numbered pins | `evals/drive-and-book-spreads.ts` and .local/drive-spreads-evidence | PASS |
| 23 pinned and 25 unpinned names in a 13 × 10 cm book | Shared layout fixture | All 48 entries fit one facing directory | `packages/book/layout.test.ts` | PASS |
| Ordinary single-photo page | Same fixture, keyboard and touch page navigation | Photo frame reaches all four trim edges, survives reload | `packages/book/layout.test.ts`, browser screenshots | PASS |
| Shared Drive OAuth | Isolated fixture database and mocked Google token exchange | Shared client, selected-file scope, registered callback, one-use state, encrypted token | `evals/drive-oauth-reuse.ts` | PASS |
| Picker error recovery | Chromium desktop and mobile, simulated Picker error callback | The error closes the Picker and restores the selection button | .local/drive-spreads-evidence/picker-error-*.png | PASS |
| Existing live Google credentials | Matt home server | Calendar OAuth and Maps browser key already reused; Drive API requests using the browser key returned HTTP 403 | Google Cloud Picker restrictions need operator action | BLOCKED |

Commands: `npm run typecheck`, `npm test`, `npm run build`, the browser and OAuth fixtures above and `evals/photobook-render.ts`. The fixture used an isolated local pgvector database, synthetic photos and cached synthetic print derivatives. No approved visual baselines were changed.

## Review

Self-review. Desktop and mobile screenshots were inspected, including the map, directory and full-bleed photo. The mobile preview exposed a long memory edit link that clipped at narrow widths. The mobile layout was corrected so those links wrap within the preview. Live Google authorization remains dependent on the project's key restrictions. See [Google Picker setup](https://developers.google.com/workspace/drive/picker/guides/web-picker).
