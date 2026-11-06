# Platform Compatibility Matrix

This matrix records the current verification status of each widget representation across target platforms. Do not promote any `Unverified (experimental)` row to `Supported` until the live platform verification gate (`TASK-022` / `TEST-019`) is executed and recorded with evidence.

| Platform / Surface | Representation | Route | Status | Refresh Behaviour | Notes |
|---|---|---|---|---|---|
| **GitHub Profile `README.md`** | Linked SVG image | `/widget.svg` | Implemented locally; live profile preview pending `TASK-022` | Static snapshot (`Cache-Control: public, max-age=0, must-revalidate`; Vercel CDN `s-maxage <= 30s`) | Outlined glyph paths (`NotoSansCJKjp-Regular.otf`), no external fonts/scripts/images, safe for GitHub Camo. |
| **GitHub Profile `README.md`** | Linked 2x PNG image | `/widget.png` | Implemented locally; live profile preview pending `TASK-022` | Static snapshot (`Cache-Control: public, max-age=0, must-revalidate`; Vercel CDN `s-maxage <= 30s`) | Native 2x PNG rasterised via `@resvg/resvg-js` (`640x600` to `1600x2880` px). |
| **Personal Website / Blog** | Live HTML `<iframe>` | `/embed` | Verified across Chromium, Firefox & WebKit (`320` & `600` px) in local E2E (`TEST-015`, `TEST-016`) | Polls `/api/recent` every 30s while visible; pauses when hidden; demotes stale active label at 30s and clears history at 5m | Works without JavaScript for initial server-rendered snapshot. Cross-origin framing permitted (`frame-ancestors *`). |
| **Personal Website / Blog** | Linked HTML `<img>` (PNG/SVG) | `/widget.png`, `/widget.svg` | Verified across Chromium, Firefox & WebKit (`320` & `600` px) in local E2E (`TEST-010`) | Static snapshot | Includes width, height, `loading="lazy"`, `decoding="async"` and descriptive `alt` text. |
| **AniList Profile (`About`)** | Native `[img(...)](...)` with PNG | `/widget.png` | **Unverified (experimental)** | Unknown until `TASK-022` | Candidate #1 in `TEST-019`. |
| **AniList Profile (`About`)** | Markdown `[![...](...)](...)` with PNG | `/widget.png` | **Unverified (experimental)** | Unknown until `TASK-022` | Candidate #2 in `TEST-019`. |
| **AniList Profile (`About`)** | Native `[img(...)](...)` with SVG | `/widget.svg` | **Unverified (experimental)** | Unknown until `TASK-022` | Candidate #3 in `TEST-019`. |
| **AniList Profile (`About`)** | Markdown `[![...](...)](...)` with SVG | `/widget.svg` | **Unverified (experimental)** | Unknown until `TASK-022` | Candidate #4 in `TEST-019`. |
| **AniList Profile (`About`)** | Standalone Markdown link `[View ...](/embed?...)` | `/embed` | Non-image fallback link | Opens `/embed` in a browser tab | Provided as an explicit link fallback if AniList rejects dynamic external image URLs. |

## Browser and Viewport Coverage (`npm run test:e2e`)

Automated Playwright verification runs against the deterministic local fixture server (`tests/serve-fixture.ts`) with outbound network access blocked across 6 projects:

- **Chromium** at `320x960` and `600x960`
- **Firefox** at `320x960` and `600x960`
- **WebKit** at `320x960` and `600x960`

Verified properties in all 6 browser/viewport projects:
- Zero horizontal overflow (`document.documentElement.scrollWidth <= window.innerWidth`).
- Normal-text contrast ratio `>= 4.5:1` in both `dark` and `light` themes.
- Keyboard-only operation of the configurator form and copy buttons, plus manual-copy fallback when clipboard access fails.
- Browser XML parsing of `/widget.svg` (zero `<parsererror>`, zero forbidden tags, zero external `<use>` references) and browser `<canvas>` pixel decoding of `/widget.png`.
- Useful initial HTML rendering on `/embed` with JavaScript disabled.
