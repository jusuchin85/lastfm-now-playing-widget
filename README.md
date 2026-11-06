# lastfm-now-playing-widget

Configurable Last.fm now-playing and recent-history widgets for profile pages and websites.

The foundations for [#1](https://github.com/jusuchin85/lastfm-now-playing-widget/issues/1), shared data layer for [#2](https://github.com/jusuchin85/lastfm-now-playing-widget/issues/2), renderers for [#3](https://github.com/jusuchin85/lastfm-now-playing-widget/issues/3), HTTP/browser features for [#4](https://github.com/jusuchin85/lastfm-now-playing-widget/issues/4) and cross-browser E2E, Redis integration suites, CI workflow, documentation and Vercel packaging for [#5](https://github.com/jusuchin85/lastfm-now-playing-widget/issues/5) are implemented locally. They include bounded Last.fm access, shared Redis coordination, SVG/PNG images, refreshing HTML and a configurator that generates platform-specific snippets.

See the [implementation plan](plan/feature-lastfm-widget-1.md) for progress and the remaining Phase 6 ([#6](https://github.com/jusuchin85/lastfm-now-playing-widget/issues/6)) real-service verification, preview deployment and live platform compatibility checks. Prebuilt Vercel CLI deployments run via `.github/workflows/deploy-vercel.yml` (approved for SHA-256 Git compatibility and gated on `npm run verify`), while `SERVICE_ENABLED=false` keeps public traffic disabled until all Phase 6 gates pass, and AniList image support remains unverified.

## Documentation

- [HTTP API and Route Reference](docs/api.md)
- [Embedding Guide (GitHub, AniList & Websites)](docs/embedding.md)
- [Deployment and Operations Runbook](docs/deployment.md)
- [Platform Compatibility Matrix](docs/compatibility.md)
- [Third-Party Notices](THIRD_PARTY_NOTICES.md)

## Development

Use Node.js 24 and npm 11.6.2. Install the locked dependencies, install the pinned Playwright browsers (`chromium`, `firefox`, `webkit`) and run the full local verification gate:

```sh
npm ci
npx playwright install chromium firefox webkit
npm run verify
node scripts/check-bundle.mjs
```

`npm run verify` runs `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run build` and `npm run test:e2e`. These checks need no real Last.fm or Redis credentials:
- Unit tests (`npm run test:unit`) use invented listening metadata, fake clocks and shared in-memory store clients while blocking live fetches and socket connections.
- Browser E2E tests (`npm run test:e2e`) start `tests/serve-fixture.ts` on `http://127.0.0.1:3100` with outbound network access disabled and exercise `/`, `/embed`, `/widget.svg`, `/widget.png` and `/api/recent` across Chromium, Firefox and WebKit at `320x960` and `600x960`.
- Real Redis integration tests (`npm run test:redis`) exercise the Lua scripts and multi-instance coordination (`tests/redis/*.test.ts`) against a dedicated disposable Upstash Redis test database configured via `TEST_UPSTASH_REDIS_REST_URL` and `TEST_UPSTASH_REDIS_REST_TOKEN`.

For authorised local service use, populate `.env.local` from the settings documented in `.env.example`, use `PUBLIC_BASE_URL=http://127.0.0.1:3000`, then run:

```sh
npm run build
npm run dev
```

The development launcher requires `.env.local`, loads it before importing the application and serves static assets on `127.0.0.1:3000`. Rebuild after changing browser/shared source files. Keep `SERVICE_ENABLED=false` until the required configuration and public-use approvals are in place; the disabled configurator remains readable and makes no Last.fm calls.

## HTTP routes and configuration

| Route | Purpose |
|-------|---------|
| `/` | Configurator with an explicit-submit PNG preview and copyable snippets. Initial loading does not query Last.fm. |
| `/health` | Process/configuration readiness only; does not query Last.fm or claim upstream health. |
| `/api/recent` | Normalised JSON for `user` and optional `count`. |
| `/widget.svg` | Self-contained SVG snapshot. |
| `/widget.png` | Native 2x PNG snapshot. |
| `/embed` | Server-rendered HTML with visible-page refresh. |

Image/embed routes also accept `theme=dark|light` and `width=320|480|600|800`. History count defaults to 10 and accepts 1 through 20. All routes support GET and HEAD; HEAD has the same status, headers and limits but no response body. Unknown paths return 404, unsupported methods return 405, and invalid parameters remain errors even in maintenance or configuration-failure states.

JSON, HTML, stale images and errors use `no-store`. Fresh cacheable images use browser revalidation and a Vercel CDN lifetime limited to the whole seconds remaining before `freshUntil`. Only those eligible images receive a final-byte SHA-256 ETag or a matching conditional 304; non-cacheable output and images with less than one second remaining receive neither. The HTTP layer checks freshness again after rendering rather than extending the snapshot's age.

Failures retain their real non-2xx status. Image errors return JSON rather than a successful replacement card; valid `/embed` requests receive explanatory error HTML. Responses use restrictive CSP, `nosniff` and no-referrer headers. Only `/embed` permits cross-origin framing.

The configurator generates stable URLs from configured `PUBLIC_BASE_URL`, never the request Host. It provides GitHub SVG/PNG, website image/iframe and visibly experimental AniList variants. The AniList standalone link is a fallback link, not evidence that a profile image works. Copy failures leave selectable snippets and visible manual-copy guidance.

## Data-layer behaviour

`getWidgetData()` validates the original request URL, applies the client limit and obtains a shared snapshot before selecting the requested history count. The default is ten completed scrobbles in addition to any current track. Count, theme, width and format do not partition the snapshot cache.

Snapshots default to 30 seconds of freshness and at most five minutes of retention from the successful fetch. Upstream cache directives can shorten or prohibit reuse. Stale output never labels a track as currently playing, and a failed refresh never renews the original timestamps. Terminal provider errors discard retained history; a non-cacheable success serves only its initiating request.

Owner-checked locks coordinate refreshes across instances. The upstream budget permits at most 60 attempts per rolling minute per operator API key, including failed attempts; the client budget permits 120 origin requests per rolling minute per HMAC-hashed address. These are application limits, not vendor-approved capacity guarantees. Deployments using the same API key must share its Redis budget store. In Vercel context, only the provider-supplied `x-vercel-forwarded-for` identity is eligible; local requests use the socket peer. Unknown production identities share one limited bucket, and image proxies can group legitimate requests behind one address.

Last.fm requests have a four-second deadline and a one-MiB decoded-body limit. When a track is actively playing and advertises a non-placeholder image on `https://lastfm.freetls.fastly.net/i/u/...`, the server fetches that thumbnail with a 1.5-second deadline and a 64-KiB byte limit, verifies PNG/JPEG magic bytes, and embeds it as a `data:image/png;base64,...` or `data:image/jpeg;base64,...` URL on `nowPlaying.artworkDataUrl` (failing open to `null` if unavailable). Redis operations have a one-second deadline and fail closed. The Redis adapter uses the SDK's command encoding with fixed-endpoint middleware because the pinned SDK's default HTTP transport cannot disable redirects. The middleware makes one request without redirects or retries and validates replies before use; it never falls back to the default transport.

## Rendering

`renderSvg()`, `renderPng()` and `renderEmbedPage()` accept supplied `WidgetData`, matching `WidgetOptions` and optional `{ now, report }` dependencies. They return an SVG string, PNG buffer or HTML string without querying Last.fm or Redis. Pass `null` for an explanatory unavailable presentation; it does not invent history or a successful fetch time. The HTTP layer retains the appropriate error status and `no-store` policy rather than treating an unavailable view as success.

The browser-safe presentation module centralises labels, palettes, geometry and absolute UTC formatting. At `freshUntil`, rendering removes the active-playing indication and labels any saved current track "Last seen playing". At `expiresAt`, rendering hides all listening history. Both transitions preserve the original observation time. An already loaded image remains a snapshot; it cannot update its own state.

Images reserve the requested history capacity even when fewer tracks exist. Logical height is `240 + 60 * count`; PNG dimensions are twice the logical dimensions, up to 1600 by 2880 pixels. SVG and PNG share local glyph paths from the bundled font and optional inline `data:image/png;base64,...` / `data:image/jpeg;base64,...` Now Playing cover art, with no system-font loading or external image/font resources. Each format has a two-MiB output limit and fails explicitly when rendering cannot meet it.

Image text uses measured glyph advances, offsets and overhangs, with grapheme-safe `...` truncation. Display-only NFC normalisation does not alter the supplied data. Unsupported image graphemes display `?` and emit a metadata-free diagnostic; full Unicode and colour-emoji coverage are not supported. SVG descriptions and HTML accessible text retain the original strings. Text that markup cannot preserve, such as NUL or lone surrogates, causes an explicit rendering failure rather than silent replacement.

HTML includes an ordered history list, validated Last.fm links, semantic `time` elements, attribution and a small live-status region. `public/widget.css` supplies responsive system-font styling; unit checks keep its palette and geometry aligned with the shared constants. Initial content needs no JavaScript. An escaped, inert template contains only approved model fields for `/assets/browser/embed.js` to hydrate and then remove; it contains no executable inline script or expired listening history.

## Live HTML refresh

The controller polls `/api/recent` every 30 seconds while visible, with one timer and one request at a time. Requests have a 15-second deadline and a 64 KiB decoded-body limit. The browser validates the normalised API contract before updating text nodes and approved Last.fm links.

Hiding the page cancels its timer and request. On return, the controller reclassifies the existing observation before refreshing once, unless a server retry deadline prevents it. Failures back off by 30, 60, 120 and then 300 seconds; longer valid `Retry-After` values take precedence, including those supplied with initial error HTML. Success resets the backoff.

Freshness and retention deadlines advance independently of fetch completion. A stalled fetch or body cancellation cannot keep a track marked active indefinitely or retain history beyond its original expiry. Temporary failures never renew those deadlines; terminal or malformed responses clear the saved observation. Unchanged track/history content stays in place rather than being replaced on every status update.

## Module and configuration boundaries

Server modules compile into `dist/`; browser/shared modules compile into `public/assets/`. Both output directories are ignored by Git. The browser TypeScript project uses an explicit file list, `composite` and `noResolve` to reject server-source and server-dependency imports before emission.

`loadConfig()` accepts an injected environment and validates required settings without making network requests. It defaults `SERVICE_ENABLED` to `false`, but still rejects missing required configuration. `.env.example` documents the settings and deliberately contains no working credentials; `.env.local` and other secret-bearing environment files are ignored.

The operator must supply a rate-limit salt with at least 32 cryptographically random bytes. Validation checks its UTF-8 byte length, not its actual entropy.

## Font provenance

The unmodified `NotoSansCJKjp-Regular.otf` includes its original copyright metadata. Its complete [SIL Open Font License](assets/fonts/OFL.txt) and [pinned provenance](assets/fonts/provenance.json) accompany it.

The font test checks the exact byte length and upstream SHA-1 Git blob IDs for both the font and licence. It computes those identities explicitly because this local repository uses SHA-256 Git objects; a local `git hash-object` result is not directly comparable to the upstream SHA-1 ID.